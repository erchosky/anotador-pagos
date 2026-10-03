-- 02_core
-- The core: who exists, which workspace they belong to, the audit trail,
-- the notification inbox, push subscriptions, idempotency, rate limiting,
-- the operational mode switch and the job ledger. Cross-cutting helpers live
-- here because every other domain calls them: `app.is_owner`, `app.log_audit`,
-- `app.guard_operational_mode`, idempotency.
--
-- Row-level security and grants for these tables are in 10_security.

set check_function_bodies = off;

create function app.claim_idempotency(p_workspace uuid, p_scope text, p_key text, p_request_hash text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_existing public.idempotency_keys;
  v_inserted integer;
begin
  if p_key is null then
    return null;
  end if;

  insert into public.idempotency_keys (workspace_id, user_id, scope, key, request_hash)
  values (p_workspace, auth.uid(), p_scope, p_key, p_request_hash)
  on conflict (workspace_id, scope, key) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 1 then
    return null;
  end if;

  select * into v_existing
  from public.idempotency_keys
  where workspace_id = p_workspace and scope = p_scope and key = p_key
  for update;

  if v_existing.request_hash is distinct from p_request_hash then
    raise exception 'idempotency_mismatch|Esta operación ya se registró con datos distintos.'
      using errcode = 'AP004';
  end if;
  if v_existing.status = 'SUCCEEDED' then
    return coalesce(v_existing.result, '{}'::jsonb);
  end if;
  raise exception 'idempotency_in_progress|La operación anterior sigue en curso.'
    using errcode = 'AP004';
end;
$$;

create function app.complete_idempotency(p_workspace uuid, p_scope text, p_key text, p_result jsonb) returns void
    language sql security definer
    set search_path to ''
    as $$
  update public.idempotency_keys
  set status = 'SUCCEEDED', result = p_result
  where workspace_id = p_workspace and scope = p_scope and key = p_key;
$$;

create function app.current_workspace() returns uuid
    language sql stable security definer
    set search_path to ''
    as $$
  select m.workspace_id
  from public.memberships m
  where m.user_id = auth.uid()
    and m.status = 'ACTIVE'
  order by case when m.role = 'OWNER' then 0 else 1 end
  limit 1;
$$;

create function app.guard_audit_append_only() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  raise exception 'audit_immutable|El registro de auditoría no se puede modificar.'
    using errcode = 'AP007';
end;
$$;

create function app.guard_operational_mode() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_mode text;
begin
  if auth.uid() is null or coalesce(current_setting('app.read_receipt', true), '') = 'on' then
    return null;
  end if;
  -- No row (an emptied database) means nobody asked for a restriction.
  select mode into v_mode from public.operational_mode where singleton;
  if coalesce(v_mode, 'NORMAL') <> 'NORMAL' then
    raise exception 'read_only_mode|La aplicación está en modo de solo lectura durante unos minutos. No se ha guardado nada.'
      using errcode = 'AP009';
  end if;
  return null;
end;
$$;

create function app.is_client(p_workspace uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.memberships m
    where m.workspace_id = p_workspace
      and m.user_id = auth.uid()
      and m.status = 'ACTIVE'
      and m.role = 'CLIENT'
  );
$$;

create function app.is_member(p_workspace uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.memberships m
    where m.workspace_id = p_workspace
      and m.user_id = auth.uid()
      and m.status = 'ACTIVE'
  );
$$;

create function app.is_owner(p_workspace uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.memberships m
    where m.workspace_id = p_workspace
      and m.user_id = auth.uid()
      and m.status = 'ACTIVE'
      and m.role = 'OWNER'
  );
$$;

create function app.log_audit(p_workspace uuid, p_event_type text, p_entity_type text, p_entity_id uuid, p_summary text default NULL::text, p_data jsonb default '{}'::jsonb, p_actor_type actor_type default 'USER'::actor_type) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_id uuid;
begin
  insert into public.audit_events (
    workspace_id, actor_user_id, actor_type, event_type, entity_type, entity_id, summary, data
  )
  values (
    p_workspace,
    case when p_actor_type = 'USER' then auth.uid() else null end,
    p_actor_type, p_event_type, p_entity_type, p_entity_id, p_summary, coalesce(p_data, '{}'::jsonb)
  )
  returning id into v_id;
  return v_id;
end;
$$;

create function app.month_label(p_month date) returns text
    language sql immutable
    set search_path to ''
    as $$
  select (array['enero','febrero','marzo','abril','mayo','junio','julio','agosto',
                'septiembre','octubre','noviembre','diciembre'])[extract(month from p_month)::int]
         || ' de ' || extract(year from p_month)::int;
$$;

create function app.require_owner(p_workspace uuid) returns void
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  if not app.is_owner(p_workspace) then
    raise exception 'forbidden|No tienes permiso para hacer esto.' using errcode = 'AP001';
  end if;
end;
$$;

create function app.touch_updated_at() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create function public.mark_viewed(p_kind text, p_id uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  if auth.uid() is null then
    return;
  end if;
  perform set_config('app.read_receipt', 'on', true);
  if p_kind = 'confirmation_request' then
    update public.payment_confirmation_requests
    set client_viewed_at = now()
    where id = p_id and client_user_id = auth.uid() and client_viewed_at is null and app.is_client(workspace_id);
  elsif p_kind = 'publication' then
    update public.weekly_report_versions v
    set client_viewed_at = now()
    where v.id = p_id and v.client_viewed_at is null and app.is_client(v.workspace_id) and app.can_read_version(v.id);
  elsif p_kind = 'day_cancellation' then
    update public.day_cancellations
    set client_viewed_at = now()
    where id = p_id and client_user_id = auth.uid() and client_viewed_at is null and app.is_client(workspace_id);
  else
    perform set_config('app.read_receipt', '', true);
    raise exception 'invalid_kind|Tipo desconocido.' using errcode = 'AP003';
  end if;
  perform set_config('app.read_receipt', '', true);
end;
$$;

create function public.purge_notifications() returns integer
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_deleted integer := 0;
  v_count integer;
  v_settings record;
begin
  for v_settings in select workspace_id, notification_retention_months from public.app_settings loop
    delete from public.notifications
    where workspace_id = v_settings.workspace_id
      and read_at is not null
      and read_at < now() - (v_settings.notification_retention_months || ' months')::interval;
    get diagnostics v_count = row_count;
    v_deleted := v_deleted + v_count;
  end loop;

  delete from public.idempotency_keys where expires_at < now();
  delete from public.rate_limit_counters where updated_at < now() - interval '2 days';
  delete from public.storage_uploads where consumed_at is not null and consumed_at < now() - interval '7 days';
  delete from public.job_runs where started_at < now() - interval '180 days';

  return v_deleted;
end;
$$;

create function public.register_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default NULL::text) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'forbidden|Hay que iniciar sesión.' using errcode = 'AP001';
  end if;
  select m.workspace_id into v_workspace
  from public.memberships m
  where m.user_id = auth.uid() and m.status = 'ACTIVE'
  order by case when m.role = 'OWNER' then 0 else 1 end
  limit 1;
  if v_workspace is null then
    raise exception 'forbidden|Esta cuenta no tiene acceso.' using errcode = 'AP001';
  end if;
  if p_endpoint is null or length(p_endpoint) not between 1 and 2048 or p_endpoint !~ '^https://' then
    raise exception 'invalid_endpoint|El dispositivo no ha dado una dirección válida.' using errcode = 'AP003';
  end if;

  insert into public.push_subscriptions (workspace_id, user_id, endpoint, p256dh, auth, user_agent)
  values (v_workspace, auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, workspace_id = excluded.workspace_id, p256dh = excluded.p256dh,
        auth = excluded.auth, user_agent = excluded.user_agent, disabled_at = null, failed_count = 0
  returning id into v_id;

  return v_id;
end;
$$;

create function public.remove_push_subscription(p_endpoint text) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  if auth.uid() is null then
    return;
  end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
end;
$$;

create function public.run_notification_jobs(p_today date default NULL::date) returns integer
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_owner record;
  v_client record;
  v_row record;
  v_created integer := 0;
  v_today date;
  v_previous_month date;
begin
  for v_owner in
    select m.workspace_id, m.user_id, w.timezone
    from public.memberships m
    join public.workspaces w on w.id = m.workspace_id
    where m.role = 'OWNER' and m.status = 'ACTIVE'
  loop
    v_today := coalesce(p_today, (now() at time zone v_owner.timezone)::date);
    v_previous_month := (date_trunc('month', v_today::timestamp) - interval '1 month')::date;

    -- 0064: el día de pago (el siguiente al último de la cuota), si aún se
    -- debe algo. Una vez por cuota. Nada si el CLIENTE ya ha dicho «ya te he
    -- pagado» y espera respuesta: ese aviso ya le ha llegado al titular.
    for v_row in
      select bp.id, bp.starts_on, bp.ends_on, a.client_user_id,
             bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
      from public.billing_periods bp
      join public.agreements a on a.id = bp.agreement_id
      where bp.workspace_id = v_owner.workspace_id
        and bp.voided_at is null
        and a.status = 'ACTIVE'
        and bp.ends_on + 1 = v_today
        and bp.amount_due_minor > app.period_allocated(bp.id)
        and not app.week_is_paused(bp.agreement_id, bp.starts_on, bp.ends_on)
        and not app.period_has_pending_cancellation(bp.id)
        and not app.agreement_has_open_notice(bp.agreement_id)
    loop
      insert into public.notifications (
        workspace_id, user_id, type, actor_type, entity_type, entity_id, payload, deep_link, dedupe_key
      )
      values (
        v_owner.workspace_id, v_owner.user_id, 'PAYMENT_DAY', 'SYSTEM',
        'billing_period', v_row.id,
        jsonb_build_object('outstanding_minor', v_row.outstanding, 'starts_on', v_row.starts_on,
                           'ends_on', v_row.ends_on, 'client_user_id', v_row.client_user_id),
        '/semanas/' || v_row.id,
        'PAYMENT_DAY:' || v_row.id
      )
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
    end loop;

    -- Ended and not fully paid, published or not (0059: the CLIENT is told
    -- about the same installments, so the OWNER is too). Not while paused
    -- (BR-23), and not while cancelled days wait for the CLIENT's signature.
    --
    -- 0064: from the day after the payment day (that day has its own notice),
    -- and not while a «ya te he pagado» waits for the OWNER. The inbox keeps
    -- its weekly row; `first` marks the one that is worth a push, so the phone
    -- is told once per installment.
    for v_row in
      select bp.id, bp.starts_on, bp.ends_on, a.client_user_id,
             bp.amount_due_minor - app.period_allocated(bp.id) as outstanding,
             not exists (
               select 1 from public.notifications n
                where n.user_id = v_owner.user_id and n.type = 'PAYMENT_OVERDUE' and n.entity_id = bp.id
             ) as first
      from public.billing_periods bp
      join public.agreements a on a.id = bp.agreement_id
      where bp.workspace_id = v_owner.workspace_id
        and bp.voided_at is null
        and a.status = 'ACTIVE'
        and bp.ends_on + 1 < v_today
        and bp.amount_due_minor > app.period_allocated(bp.id)
        and not app.week_is_paused(bp.agreement_id, bp.starts_on, bp.ends_on)
        and not app.period_has_pending_cancellation(bp.id)
        and not app.agreement_has_open_notice(bp.agreement_id)
    loop
      insert into public.notifications (
        workspace_id, user_id, type, actor_type, entity_type, entity_id, payload, deep_link, dedupe_key
      )
      values (
        v_owner.workspace_id, v_owner.user_id, 'PAYMENT_OVERDUE', 'SYSTEM',
        'billing_period', v_row.id,
        jsonb_build_object('outstanding_minor', v_row.outstanding, 'starts_on', v_row.starts_on, 'ends_on', v_row.ends_on,
                           'client_user_id', v_row.client_user_id, 'first', v_row.first),
        '/semanas/' || v_row.id,
        'PAYMENT_OVERDUE:' || v_row.id || ':' || to_char(v_today, 'IYYY-IW')
      )
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
    end loop;

    -- Unpublished work: not for an installment settled from the history
    -- (there was never going to be a report), nor for one cancelled in full.
    for v_row in
      select bp.id, bp.starts_on, bp.ends_on
      from public.billing_periods bp
      left join public.weekly_reports wr on wr.billing_period_id = bp.id
      where bp.workspace_id = v_owner.workspace_id
        and bp.voided_at is null
        and bp.ends_on < v_today
        and bp.amount_due_minor > 0
        and (wr.id is null or wr.published_version_id is null)
        and not app.week_is_paused(bp.agreement_id, bp.starts_on, bp.ends_on)
        and not exists (
          select 1 from public.payment_allocations pa
          join public.payments p on p.id = pa.payment_id
          where pa.billing_period_id = bp.id and p.historical and p.status = 'RECORDED'
        )
    loop
      insert into public.notifications (
        workspace_id, user_id, type, actor_type, entity_type, entity_id, payload, deep_link, dedupe_key
      )
      values (
        v_owner.workspace_id, v_owner.user_id, 'WEEK_UNPUBLISHED_REMINDER', 'SYSTEM',
        'billing_period', v_row.id,
        jsonb_build_object('starts_on', v_row.starts_on, 'ends_on', v_row.ends_on),
        '/semanas/' || v_row.id,
        'WEEK_UNPUBLISHED:' || v_row.id
      )
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
    end loop;

    -- External income reminders retired (0038).

    if not exists (
      select 1 from public.monthly_closures
      where workspace_id = v_owner.workspace_id
        and month = v_previous_month
        and status = 'CLOSED'
    ) then
      insert into public.notifications (
        workspace_id, user_id, type, actor_type, entity_type, entity_id, payload, deep_link, dedupe_key
      )
      values (
        v_owner.workspace_id, v_owner.user_id, 'MONTH_CLOSE_READY', 'SYSTEM',
        'monthly_closure', null,
        jsonb_build_object('month', to_char(v_previous_month, 'YYYY-MM')),
        '/informes/cierre?mes=' || to_char(v_previous_month, 'YYYY-MM'),
        'MONTH_CLOSE_READY:' || to_char(v_previous_month, 'YYYY-MM')
      )
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
    end if;
  end loop;

    -- El CLIENTE, una vez por cuota, el día en que pasa a vencida (0058).
    --
    -- Misma definición de vencida que usa la pantalla de cobertura
    -- (`coverage.ts`): terminada y con saldo. La ventana de siete días es
    -- tolerancia para un cron que se saltó un día, no una fecha nueva: sin
    -- ella, el primer arranque avisaría de todo el histórico de golpe. La
    -- clave de deduplicación no lleva fecha, así que es un aviso por cuota y
    -- para siempre; el índice único `notifications_dedupe` convierte
    -- cualquier repetición en cero filas por mucho que el cron se repita. Una
    -- cuota ya cubierta cuando corre el trabajo no entra en el select.
    --
    -- 0059: nada durante una pausa (BR-23) ni mientras hay días cancelados
    -- esperando su firma; si ese ticket se retira, caduca o se anula, la
    -- ventana de siete días cuenta desde ese momento.
    for v_client in
      select m.workspace_id, m.user_id, w.timezone, a.id as agreement_id
      from public.memberships m
      join public.workspaces w on w.id = m.workspace_id
      join public.agreements a on a.workspace_id = m.workspace_id and a.client_user_id = m.user_id
      where m.role = 'CLIENT' and m.status = 'ACTIVE' and a.status = 'ACTIVE'
    loop
      v_today := coalesce(p_today, (now() at time zone v_client.timezone)::date);

      -- 0060: el último día de la cuota, «mañana vence», si aún debe algo.
      -- 0064: tampoco si ya ha dicho «ya te he pagado» y espera respuesta.
      for v_row in
        select bp.id, bp.starts_on, bp.ends_on,
               bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
        from public.billing_periods bp
        where bp.workspace_id = v_client.workspace_id
          and bp.agreement_id = v_client.agreement_id
          and bp.voided_at is null
          and bp.ends_on = v_today
          and bp.amount_due_minor > app.period_allocated(bp.id)
          and not app.week_is_paused(bp.agreement_id, bp.starts_on, bp.ends_on)
          and not app.period_has_pending_cancellation(bp.id)
          and not app.agreement_has_open_notice(bp.agreement_id)
      loop
        insert into public.notifications (
          workspace_id, user_id, type, actor_type, entity_type, entity_id, payload, deep_link, dedupe_key
        )
        values (
          v_client.workspace_id, v_client.user_id, 'INSTALLMENT_DUE_SOON', 'SYSTEM',
          'billing_period', v_row.id,
          jsonb_build_object('outstanding_minor', v_row.outstanding, 'starts_on', v_row.starts_on,
                             'ends_on', v_row.ends_on, 'due_on', v_row.ends_on + 1),
          '/cliente/calendario?mes=' || to_char(v_row.starts_on, 'YYYY-MM'),
          'INSTALLMENT_DUE_SOON:' || v_row.id
        )
        on conflict do nothing;
        if found then v_created := v_created + 1; end if;
      end loop;

      -- 0064: el día de pago, «hoy es día de pago», con lo que falta.
      for v_row in
        select bp.id, bp.starts_on, bp.ends_on,
               bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
        from public.billing_periods bp
        where bp.workspace_id = v_client.workspace_id
          and bp.agreement_id = v_client.agreement_id
          and bp.voided_at is null
          and bp.ends_on + 1 = v_today
          and bp.amount_due_minor > app.period_allocated(bp.id)
          and not app.week_is_paused(bp.agreement_id, bp.starts_on, bp.ends_on)
          and not app.period_has_pending_cancellation(bp.id)
          and not app.agreement_has_open_notice(bp.agreement_id)
      loop
        insert into public.notifications (
          workspace_id, user_id, type, actor_type, entity_type, entity_id, payload, deep_link, dedupe_key
        )
        values (
          v_client.workspace_id, v_client.user_id, 'PAYMENT_DAY', 'SYSTEM',
          'billing_period', v_row.id,
          jsonb_build_object('outstanding_minor', v_row.outstanding, 'starts_on', v_row.starts_on,
                             'ends_on', v_row.ends_on, 'due_on', v_row.ends_on + 1),
          case
            when exists (
              select 1 from public.weekly_reports wr
               where wr.billing_period_id = v_row.id and wr.published_version_id is not null
            ) then '/cliente/semanas/' || v_row.id
            else '/cliente/calendario?mes=' || to_char(v_row.starts_on, 'YYYY-MM')
          end,
          'PAYMENT_DAY:' || v_row.id
        )
        on conflict do nothing;
        if found then v_created := v_created + 1; end if;
      end loop;

      -- 0064: vencida desde el día siguiente al de pago (ese día tiene su
      -- propio aviso), y no mientras un «ya te he pagado» espera respuesta.
      -- La ventana de siete días cuenta desde entonces.
      for v_row in
        select bp.id, bp.starts_on, bp.ends_on,
               bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
        from public.billing_periods bp
        where bp.workspace_id = v_client.workspace_id
          and bp.agreement_id = v_client.agreement_id
          and bp.voided_at is null
          and bp.ends_on + 1 < v_today
          and v_today - greatest(bp.ends_on + 1, coalesce(app.period_cancellation_released_on(bp.id, v_client.timezone), bp.ends_on + 1)) <= 7
          and bp.amount_due_minor > app.period_allocated(bp.id)
          and not app.week_is_paused(bp.agreement_id, bp.starts_on, bp.ends_on)
          and not app.period_has_pending_cancellation(bp.id)
          and not app.agreement_has_open_notice(bp.agreement_id)
      loop
        insert into public.notifications (
          workspace_id, user_id, type, actor_type, entity_type, entity_id, payload, deep_link, dedupe_key
        )
        values (
          v_client.workspace_id, v_client.user_id, 'INSTALLMENT_OVERDUE', 'SYSTEM',
          'billing_period', v_row.id,
          jsonb_build_object('outstanding_minor', v_row.outstanding, 'starts_on', v_row.starts_on, 'ends_on', v_row.ends_on),
          -- Where the CLIENT understands this installment. Their page for it
          -- exists only once the work is published; when it is not, the
          -- coverage screen for that month says the same thing and always
          -- opens. A notification that lands on «esta página no existe» is
          -- worse than no notification.
          case
            when exists (
              select 1 from public.weekly_reports wr
               where wr.billing_period_id = v_row.id and wr.published_version_id is not null
            ) then '/cliente/semanas/' || v_row.id
            else '/cliente/calendario?mes=' || to_char(v_row.starts_on, 'YYYY-MM')
          end,
          'INSTALLMENT_OVERDUE:' || v_row.id
        )
        on conflict do nothing;
        if found then v_created := v_created + 1; end if;
      end loop;
    end loop;

  return v_created;
end;
$$;

create function public.set_operational_mode(p_mode text, p_reason text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
begin
  select m.workspace_id into v_workspace
  from public.memberships m
  where m.user_id = auth.uid() and m.role = 'OWNER' and m.status = 'ACTIVE'
  limit 1;
  if v_workspace is null then
    raise exception 'forbidden|Solo el titular puede cambiar el modo.' using errcode = 'AP001';
  end if;
  if p_mode not in ('NORMAL', 'READ_ONLY', 'MAINTENANCE') then
    raise exception 'invalid_mode|Modo desconocido.' using errcode = 'AP003';
  end if;

  insert into public.operational_mode (singleton, mode, reason, changed_at, changed_by)
  values (true, p_mode, nullif(btrim(p_reason), ''), now(), auth.uid())
  on conflict (singleton) do update
    set mode = excluded.mode, reason = excluded.reason, changed_at = excluded.changed_at, changed_by = excluded.changed_by;

  perform app.log_audit(v_workspace, 'system.mode_changed', 'workspace', v_workspace,
    'Modo operativo: ' || p_mode, jsonb_build_object('mode', p_mode, 'reason', p_reason));

  return jsonb_build_object('mode', p_mode);
end;
$$;

create function public.setup_workspace(p_owner_user_id uuid, p_owner_display_name text, p_workspace_name text default 'Anotador Pagos'::text, p_agreement_name text default 'Acuerdo mensual'::text, p_agreement_starts_on date default NULL::date, p_weekly_amount_minor bigint default 30000, p_timezone text default 'Europe/Madrid'::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
  v_agreement uuid;
  v_starts_on date;
  v_today date;
begin
  if exists (select 1 from public.memberships where role = 'OWNER' and status = 'ACTIVE') then
    raise exception 'already_bootstrapped|Ya existe un OWNER. El arranque inicial está cerrado.'
      using errcode = 'AP004';
  end if;

  insert into public.profiles (id, display_name)
  values (p_owner_user_id, p_owner_display_name)
  on conflict (id) do update set display_name = excluded.display_name;

  insert into public.workspaces (name, timezone)
  values (p_workspace_name, p_timezone)
  returning id into v_workspace;

  insert into public.memberships (workspace_id, user_id, role) values (v_workspace, p_owner_user_id, 'OWNER');
  insert into public.app_settings (workspace_id) values (v_workspace);

  insert into public.payment_methods (workspace_id, code, name, sort_order) values
    (v_workspace, 'PAYPAL', 'PayPal', 1),
    (v_workspace, 'CASH', 'Efectivo', 2),
    (v_workspace, 'BANK_TRANSFER', 'Transferencia bancaria', 3),
    (v_workspace, 'OTHER', 'Otro', 4);

  insert into public.income_sources (workspace_id, code, name, icon, is_system, sort_order) values
    (v_workspace, 'CLIENT_WORK', 'Trabajo del acuerdo', 'briefcase', true, 1),
    (v_workspace, 'TWITCH', 'Twitch', 'twitch', false, 2),
    (v_workspace, 'OTHER', 'Otros ingresos', 'circle-dollar-sign', false, 3),
    (v_workspace, 'INITIAL', 'Saldo inicial / desconocido', 'help-circle', true, 4),
    (v_workspace, 'EXTRA', 'Extra del cliente', 'gift', true, 5);

  insert into public.expense_categories (workspace_id, name, icon, sort_order) values
    (v_workspace, 'Alimentación', 'utensils', 1),
    (v_workspace, 'Tecnología', 'cpu', 2),
    (v_workspace, 'Ocio', 'gamepad-2', 3),
    (v_workspace, 'Transporte', 'bus', 4),
    (v_workspace, 'Suscripciones', 'repeat', 5),
    (v_workspace, 'Compras', 'shopping-bag', 6),
    (v_workspace, 'Otros', 'ellipsis', 7);

  -- The agreement starts on the day given, or the first day of this month;
  -- the monthly amount (`p_weekly_amount_minor` keeps its name for the callers).
  v_today := (now() at time zone p_timezone)::date;
  v_starts_on := coalesce(p_agreement_starts_on, date_trunc('month', v_today::timestamp)::date);

  insert into public.agreements (workspace_id, name, status, starts_on)
  values (v_workspace, p_agreement_name, 'ACTIVE', v_starts_on)
  returning id into v_agreement;

  insert into public.agreement_rates (workspace_id, agreement_id, amount_minor, effective_from)
  values (v_workspace, v_agreement, p_weekly_amount_minor, date_trunc('month', v_starts_on::timestamp)::date);

  perform app.log_audit(
    v_workspace, 'workspace.created', 'workspace', v_workspace, p_workspace_name,
    jsonb_build_object('agreement_id', v_agreement, 'monthly_amount_minor', p_weekly_amount_minor),
    'SYSTEM'
  );

  return jsonb_build_object(
    'workspace_id', v_workspace,
    'agreement_id', v_agreement,
    'starts_on', v_starts_on
  );
end;
$$;

create function public.workspace_members(p_workspace uuid) returns table(user_id uuid, display_name text, email text, role member_role, status member_status, created_at timestamp with time zone, is_self boolean)
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  perform app.require_owner(p_workspace);

  return query
  select
    m.user_id,
    p.display_name,
    u.email::text,
    m.role,
    m.status,
    m.created_at,
    (m.user_id = auth.uid()) as is_self
  from public.memberships m
  join public.profiles p on p.id = m.user_id
  left join auth.users u on u.id = m.user_id
  where m.workspace_id = p_workspace
  order by case when m.role = 'OWNER' then 0 else 1 end, p.display_name;
end;
$$;

create table public.app_settings (
    workspace_id uuid not null,
    notification_retention_months smallint default 12 not null,
    attachment_deletion_grace_days smallint default 30 not null,
    export_retention_days smallint default 7 not null,
    storage_max_file_bytes bigint default 10485760 not null,
    storage_max_total_bytes bigint default '2147483648'::bigint not null,
    allowed_mime_types text[] default array['image/png'::text, 'image/jpeg'::text, 'image/webp'::text, 'application/pdf'::text] not null,
    export_rate_per_minute smallint default 5 not null,
    features jsonb default '{}'::jsonb not null,
    updated_at timestamp with time zone default now() not null,
    updated_by uuid,
    max_extra_minor bigint default 50000 not null,
    constraint app_settings_attachment_deletion_grace_days_check check (((attachment_deletion_grace_days >= 1) and (attachment_deletion_grace_days <= 365))),
    constraint app_settings_export_rate_per_minute_check check ((export_rate_per_minute > 0)),
    constraint app_settings_export_retention_days_check check (((export_retention_days >= 1) and (export_retention_days <= 90))),
    constraint app_settings_max_extra_minor_check check ((max_extra_minor > 0)),
    constraint app_settings_notification_retention_months_check check (((notification_retention_months >= 1) and (notification_retention_months <= 120))),
    constraint app_settings_storage_max_file_bytes_check check ((storage_max_file_bytes > 0)),
    constraint app_settings_storage_max_total_bytes_check check ((storage_max_total_bytes > 0))
);

create table public.audit_events (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    actor_user_id uuid,
    actor_type public.actor_type default 'USER'::public.actor_type not null,
    event_type text not null,
    entity_type text not null,
    entity_id uuid,
    summary text,
    data jsonb default '{}'::jsonb not null,
    created_at timestamp with time zone default now() not null,
    constraint audit_events_event_type_check check ((event_type ~ '^[a-z_]+\.[a-z_]+$'::text))
);

create table public.memberships (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    user_id uuid not null,
    role public.member_role not null,
    status public.member_status default 'ACTIVE'::public.member_status not null,
    created_at timestamp with time zone default now() not null,
    revoked_at timestamp with time zone,
    constraint memberships_revoked_consistency check (((status = 'REVOKED'::public.member_status) = (revoked_at is not null)))
);

create table public.profiles (
    id uuid not null,
    display_name text not null,
    username public.citext,
    avatar_url text,
    locale text default 'es-ES'::text not null,
    timezone text,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    constraint profiles_display_name_check check (((length(btrim(display_name)) >= 1) and (length(btrim(display_name)) <= 80))),
    constraint profiles_username_check check (((username is null) or (username operator(public.~) '^[a-z0-9_.-]{3,32}$'::public.citext)))
);

create table public.idempotency_keys (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    user_id uuid,
    scope text not null,
    key text not null,
    request_hash text not null,
    status public.idempotency_status default 'IN_PROGRESS'::public.idempotency_status not null,
    result jsonb,
    created_at timestamp with time zone default now() not null,
    expires_at timestamp with time zone default (now() + '24:00:00'::interval) not null,
    constraint idempotency_keys_key_check check (((length(key) >= 8) and (length(key) <= 128))),
    constraint idempotency_keys_scope_check check (((length(scope) >= 1) and (length(scope) <= 64)))
);

create table public.job_runs (
    id uuid default gen_random_uuid() not null,
    job text not null,
    execution_id text not null,
    started_at timestamp with time zone default now() not null,
    finished_at timestamp with time zone,
    ok boolean,
    processed integer default 0 not null,
    failed integer default 0 not null,
    duration_ms integer,
    details jsonb default '{}'::jsonb not null,
    constraint job_runs_execution_id_check check (((length(execution_id) >= 1) and (length(execution_id) <= 64))),
    constraint job_runs_job_check check (((length(job) >= 1) and (length(job) <= 64)))
);


create function public.claim_notifications_to_push(p_types text[])
returns table(id uuid, user_id uuid, type text, deep_link text)
    language sql volatile security definer
    set search_path to ''
    as $$
  update public.notifications n
     set pushed_at = now()
   where n.id in (
     select n2.id
       from public.notifications n2
      where n2.pushed_at is null
        and n2.read_at is null
        and n2.created_at > now() - interval '1 day'
        and n2.type::text = any(p_types)
      order by n2.created_at
      limit 200
      for update skip locked
   )
  returning n.id, n.user_id, n.type::text, n.deep_link;
$$;

create table public.notifications (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    user_id uuid not null,
    type public.notification_type not null,
    actor_user_id uuid,
    actor_type public.actor_type default 'USER'::public.actor_type not null,
    entity_type text,
    entity_id uuid,
    payload jsonb default '{}'::jsonb not null,
    deep_link text,
    channel public.notification_channel default 'IN_APP'::public.notification_channel not null,
    read_at timestamp with time zone,
    created_at timestamp with time zone default now() not null,
    dedupe_key text,
    pushed_at timestamp with time zone
);

create table public.operational_mode (
    singleton boolean default true not null,
    mode text default 'NORMAL'::text not null,
    reason text,
    changed_at timestamp with time zone default now() not null,
    changed_by uuid,
    constraint operational_mode_mode_check check ((mode = any (array['NORMAL'::text, 'READ_ONLY'::text, 'MAINTENANCE'::text]))),
    constraint operational_mode_reason_check check (((reason is null) or (length(reason) <= 280))),
    constraint operational_mode_singleton_check check (singleton)
);

create table public.push_subscriptions (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    user_id uuid not null,
    endpoint text not null,
    p256dh text not null,
    auth text not null,
    user_agent text,
    created_at timestamp with time zone default now() not null,
    last_success_at timestamp with time zone,
    failed_count integer default 0 not null,
    disabled_at timestamp with time zone,
    constraint push_subscriptions_auth_check check (((length(auth) >= 1) and (length(auth) <= 512))),
    constraint push_subscriptions_endpoint_check check (((length(endpoint) >= 1) and (length(endpoint) <= 2048))),
    constraint push_subscriptions_failed_count_check check ((failed_count >= 0)),
    constraint push_subscriptions_p256dh_check check (((length(p256dh) >= 1) and (length(p256dh) <= 512))),
    constraint push_subscriptions_user_agent_check check (((user_agent is null) or (length(user_agent) <= 300)))
);

create table public.rate_limit_counters (
    bucket_key text not null,
    window_started_at timestamp with time zone default now() not null,
    count integer default 0 not null,
    updated_at timestamp with time zone default now() not null
);

create table public.workspaces (
    id uuid default gen_random_uuid() not null,
    name text not null,
    timezone text default 'Europe/Madrid'::text not null,
    currency public.currency_code default 'EUR' not null,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    constraint workspaces_name_check check (((length(btrim(name)) >= 1) and (length(btrim(name)) <= 120)))
);

alter table only public.app_settings
    add constraint app_settings_pkey primary key (workspace_id);

alter table only public.audit_events
    add constraint audit_events_pkey primary key (id);

alter table only public.idempotency_keys
    add constraint idempotency_keys_pkey primary key (id);

alter table only public.idempotency_keys
    add constraint idempotency_keys_unique unique (workspace_id, scope, key);

alter table only public.job_runs
    add constraint job_runs_pkey primary key (id);

alter table only public.memberships
    add constraint memberships_pkey primary key (id);

alter table only public.memberships
    add constraint memberships_unique_user unique (workspace_id, user_id);

alter table only public.notifications
    add constraint notifications_pkey primary key (id);

alter table only public.operational_mode
    add constraint operational_mode_pkey primary key (singleton);

alter table only public.profiles
    add constraint profiles_pkey primary key (id);

alter table only public.profiles
    add constraint profiles_username_key unique (username);

alter table only public.push_subscriptions
    add constraint push_subscriptions_endpoint_key unique (endpoint);

alter table only public.push_subscriptions
    add constraint push_subscriptions_pkey primary key (id);

alter table only public.rate_limit_counters
    add constraint rate_limit_counters_pkey primary key (bucket_key);

alter table only public.workspaces
    add constraint workspaces_pkey primary key (id);

create index audit_events_entity on public.audit_events using btree (entity_type, entity_id, created_at desc);

create index audit_events_recent on public.audit_events using btree (workspace_id, created_at desc);

create index audit_events_type on public.audit_events using btree (workspace_id, event_type, created_at desc);

create index audit_events_actor_user_id_fk on public.audit_events using btree (actor_user_id);

create index app_settings_updated_by_fk on public.app_settings using btree (updated_by);

create index notifications_actor_user_id_fk on public.notifications using btree (actor_user_id);

create index idempotency_keys_user_id_fk on public.idempotency_keys using btree (user_id);

create index idempotency_keys_expiry on public.idempotency_keys using btree (expires_at);

create index job_runs_by_job on public.job_runs using btree (job, started_at desc);

create unique index memberships_single_owner on public.memberships using btree (workspace_id) where ((role = 'OWNER'::public.member_role) and (status = 'ACTIVE'::public.member_status));

create index memberships_user on public.memberships using btree (user_id) where (status = 'ACTIVE'::public.member_status);

create unique index notifications_dedupe on public.notifications using btree (workspace_id, user_id, dedupe_key) where (dedupe_key is not null);

create index notifications_inbox on public.notifications using btree (user_id, created_at desc);

create index notifications_unread on public.notifications using btree (user_id, created_at desc) where (read_at is null);

create index notifications_pending_push on public.notifications using btree (created_at) where ((pushed_at is null) and (read_at is null));

create index push_subscriptions_by_user on public.push_subscriptions using btree (user_id) where (disabled_at is null);

create index push_subscriptions_workspace_id_fk on public.push_subscriptions using btree (workspace_id);

create trigger app_settings_operational_mode before insert or delete or update on public.app_settings for each statement execute function app.guard_operational_mode();

create trigger app_settings_touch before update on public.app_settings for each row execute function app.touch_updated_at();

create trigger audit_events_append_only before delete or update on public.audit_events for each row execute function app.guard_audit_append_only();

create trigger memberships_operational_mode before insert or delete or update on public.memberships for each statement execute function app.guard_operational_mode();

create trigger profiles_touch before update on public.profiles for each row execute function app.touch_updated_at();

create trigger workspaces_touch before update on public.workspaces for each row execute function app.touch_updated_at();

alter table only public.app_settings
    add constraint app_settings_updated_by_fkey foreign key (updated_by) references public.profiles(id) on delete restrict;

alter table only public.app_settings
    add constraint app_settings_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.audit_events
    add constraint audit_events_actor_user_id_fkey foreign key (actor_user_id) references public.profiles(id) on delete set null;

alter table only public.audit_events
    add constraint audit_events_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.idempotency_keys
    add constraint idempotency_keys_user_id_fkey foreign key (user_id) references public.profiles(id) on delete restrict;

alter table only public.idempotency_keys
    add constraint idempotency_keys_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.memberships
    add constraint memberships_user_id_fkey foreign key (user_id) references public.profiles(id) on delete cascade;

alter table only public.memberships
    add constraint memberships_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.notifications
    add constraint notifications_actor_user_id_fkey foreign key (actor_user_id) references public.profiles(id) on delete set null;

alter table only public.notifications
    add constraint notifications_user_id_fkey foreign key (user_id) references public.profiles(id) on delete cascade;

alter table only public.notifications
    add constraint notifications_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.profiles
    add constraint profiles_id_fkey foreign key (id) references auth.users(id) on delete cascade;

alter table only public.push_subscriptions
    add constraint push_subscriptions_user_id_fkey foreign key (user_id) references public.profiles(id) on delete cascade;

alter table only public.push_subscriptions
    add constraint push_subscriptions_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

create function app.owner_workspaces() returns uuid[]
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(array_agg(m.workspace_id), '{}')
  from public.memberships m
  where m.user_id = auth.uid() and m.status = 'ACTIVE' and m.role = 'OWNER';
$$;

create function app.member_workspaces() returns uuid[]
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(array_agg(m.workspace_id), '{}')
  from public.memberships m
  where m.user_id = auth.uid() and m.status = 'ACTIVE';
$$;
