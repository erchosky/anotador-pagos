-- 0064 · Avisos del día de pago, con importes y en un tono más cercano.
--
-- Lo pidió el titular el 2026-09-27: que el móvil diga «¡Hoy es día de pago!»
-- a los dos lados, que el CLIENTE vea el importe que le toca y que el titular
-- se entere si una cuota sigue sin cobrar. Los textos viven en la aplicación
-- (`src/modules/push/payload.ts`); aquí solo cambia qué avisos se crean y
-- cuándo:
--
--   · `PAYMENT_DAY`, nuevo: el día siguiente al último de la cuota, al CLIENTE
--     y al titular, una vez por cuota, si aún se debe algo.
--   · `INSTALLMENT_OVERDUE` (CLIENTE) y `PAYMENT_OVERDUE` (titular) empiezan
--     el día después del de pago, no el mismo día. El del titular marca
--     `first` en la primera fila de cada cuota: esa es la que va al móvil.
--   · Ninguno de los cuatro, ni «mañana vence», mientras un «ya te he pagado»
--     espera respuesta (`app.agreement_has_open_notice`).
--
-- Sin DML: no toca dinero ni avisos ya creados.

alter type public.notification_type add value if not exists 'PAYMENT_DAY';

set check_function_bodies = off;

create function app.agreement_has_open_notice(p_agreement uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.payment_notices n
    where n.agreement_id = p_agreement and n.resolved_at is null and n.dismissed_at is null
  );
$$;

create or replace function public.run_notification_jobs(p_today date default NULL::date) returns integer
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

create or replace function app.schema_version() returns text
    language sql immutable
    set search_path to ''
    as $$
  select 'v1.11-2026-09-27';
$$;

revoke all on function app.agreement_has_open_notice(uuid) from public, anon, authenticated;
grant execute on function app.agreement_has_open_notice(uuid) to service_role;
revoke all on function public.run_notification_jobs(date) from public, anon, authenticated;
grant execute on function public.run_notification_jobs(date) to service_role;
