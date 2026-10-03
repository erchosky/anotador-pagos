-- 0058 · El recibo compartible, y el aviso de cuota vencida para el CLIENTE
--
-- Dos cosas que no existían y una que sí.
--
-- El recibo: un enlace que enseña UN pago sin sesión. Copia entero el patrón
-- de `payment_confirmation_requests` — token de 256 bits guardado como
-- sha256, caducidad, revocación — porque ese patrón ya está probado. Lo que
-- devuelve lo construye `app.receipt_payload`, que nombra campo por campo lo
-- que sale: importe, base, extra, método, fecha, cuotas cubiertas y si está
-- confirmado. Nunca un id interno, nunca la firma, nunca un adjunto, nunca
-- una cifra de otro pago.
--
-- El aviso: `run_notification_jobs()` ya recorre los vencidos cada mañana
-- para el OWNER. Se le añade el bucle del CLIENTE, con el mismo predicado de
-- vencida (`ends_on < hoy` y queda saldo) y la clave de deduplicación SIN el
-- componente de semana, para que sea un aviso por cuota y no un recordatorio
-- semanal. El índice único `notifications_dedupe` hace el resto: cron no
-- puede duplicarlo aunque se ejecute mil veces.

set check_function_bodies = off;

-- El CLIENTE tiene su propio tipo: `PAYMENT_OVERDUE` es del OWNER, dice
-- «pendiente de cobro» y se repite cada semana a propósito.
alter type public.notification_type add value if not exists 'INSTALLMENT_OVERDUE';

create table if not exists public.payment_receipt_links (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    payment_id uuid not null,
    token_hash bytea not null,
    expires_at timestamp with time zone not null,
    revoked_at timestamp with time zone,
    revoked_by uuid,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    last_viewed_at timestamp with time zone,
    view_count integer default 0 not null,
    constraint payment_receipt_links_pkey primary key (id),
    constraint payment_receipt_links_workspace_fkey foreign key (workspace_id) references public.workspaces(id) on delete cascade,
    constraint payment_receipt_links_payment_fkey foreign key (payment_id) references public.payments(id) on delete cascade,
    constraint payment_receipt_links_revoked_consistency check (((revoked_at is null) = (revoked_by is null)))
);

create unique index if not exists payment_receipt_links_token on public.payment_receipt_links using btree (token_hash);
-- Un enlace vivo por pago: regenerar revoca el anterior, así que el que se
-- compartió deja de abrir en el mismo acto.
create unique index if not exists payment_receipt_links_live on public.payment_receipt_links using btree (payment_id) where (revoked_at is null);
create index if not exists payment_receipt_links_payment_fk on public.payment_receipt_links using btree (payment_id);
create index if not exists payment_receipt_links_workspace_fk on public.payment_receipt_links using btree (workspace_id);

alter table public.payment_receipt_links enable row level security;

drop policy if exists receipt_links_owner_read on public.payment_receipt_links;
create policy receipt_links_owner_read on public.payment_receipt_links
  for select to authenticated using (workspace_id = any (app.owner_workspaces()));

-- La tabla se escribe sólo desde las funciones de abajo, que son security
-- definer: ninguna sesión inserta ni actualiza filas aquí a mano.
revoke all on public.payment_receipt_links from public, anon, authenticated;
grant select on public.payment_receipt_links to authenticated;
grant all on public.payment_receipt_links to service_role;


-- ---------------------------------------------------------------------------
-- Lo que el recibo enseña, nombrado campo por campo.
--
-- Una lista blanca, no un `select *`: si mañana `payments` gana una columna,
-- no aparece sola en un enlace público. Fuera quedan, a propósito, los ids
-- internos, la ruta y el hash de la firma, los adjuntos y cualquier cifra que
-- no sea de este pago.
-- ---------------------------------------------------------------------------
create or replace function app.receipt_payload(p_payment uuid) returns jsonb
    language sql stable security definer
    set search_path to ''
    as $$
  select jsonb_build_object(
    'base_minor',      p.amount_minor::bigint,
    'extra_minor',     p.extra_minor::bigint,
    'total_minor',     (p.amount_minor + p.extra_minor)::bigint,
    'refunded_minor',  app.payment_refunded(p.id)::bigint,
    'currency',        p.currency,
    'method',          coalesce(pm.name, 'Sin método'),
    'paid_at',         p.paid_at,
    -- Ya resuelta en la zona del espacio: el recibo lo abre cualquiera, desde
    -- cualquier huso, y la fecha de un pago no puede bailar por eso.
    'paid_on',         (p.paid_at at time zone w.timezone)::date,
    'date_precision',  p.date_precision,
    'kind',            p.kind,
    'voided',          p.status = 'VOIDED',
    -- Que está firmado, y cuándo. Nunca la imagen ni su hash.
    'confirmed',       c.id is not null,
    'confirmed_on',    (c.confirmed_at at time zone w.timezone)::date,
    'installments',    coalesce((
      select jsonb_agg(jsonb_build_object(
               'starts_on', x.starts_on,
               'ends_on',   x.ends_on,
               'amount_minor', x.applied
             ) order by x.starts_on)
      from (
        select bp.starts_on, bp.ends_on,
               sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor::bigint else -pa.amount_minor::bigint end) as applied
        from public.payment_allocations pa
        join public.billing_periods bp on bp.id = pa.billing_period_id
        where pa.payment_id = p.id
        group by bp.id, bp.starts_on, bp.ends_on
        having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor::bigint else -pa.amount_minor::bigint end) <> 0
      ) x), '[]'::jsonb)
  )
  from public.payments p
  join public.workspaces w on w.id = p.workspace_id
  left join public.payment_methods pm on pm.id = p.payment_method_id
  left join public.payment_confirmations c on c.payment_id = p.id
  where p.id = p_payment;
$$;

revoke all on function app.receipt_payload(uuid) from public, anon, authenticated;
grant execute on function app.receipt_payload(uuid) to service_role;


-- ---------------------------------------------------------------------------
-- Crear, revocar y leer el enlace.
--
-- 30 días de caducidad por defecto: un recibo se comparte recién pagado y se
-- consulta una o dos veces, así que una URL pública que viva más es pasivo
-- sin contrapartida. Es regenerable, así que caducar no pierde nada. El
-- enlace de confirmación vive 14 días; el mismo orden de magnitud a propósito.
-- ---------------------------------------------------------------------------
create or replace function public.create_payment_receipt_link(p_payment uuid, p_token text, p_expires_in_days integer default 30)
    returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_payment public.payments;
  v_link public.payment_receipt_links;
begin
  if length(coalesce(p_token, '')) < 32 then
    raise exception 'invalid_token|No hemos podido crear el enlace. Inténtalo otra vez.' using errcode = 'AP001';
  end if;
  if p_expires_in_days < 1 or p_expires_in_days > 365 then
    raise exception 'invalid_expiry|La caducidad debe estar entre 1 y 365 días.' using errcode = 'AP001';
  end if;

  select * into v_payment from public.payments where id = p_payment;
  if v_payment.id is null then
    raise exception 'not_found|No hemos encontrado ese pago.' using errcode = 'AP001';
  end if;
  perform app.require_owner(v_payment.workspace_id);

  if v_payment.kind <> 'PAYMENT' then
    raise exception 'not_a_payment|Sólo se comparte el recibo de un pago.' using errcode = 'AP001';
  end if;

  -- Regenerar revoca el anterior en el mismo acto: el enlace que ya se envió
  -- deja de abrir, que es justo lo que se espera de «generar uno nuevo».
  update public.payment_receipt_links
     set revoked_at = now(), revoked_by = auth.uid()
   where payment_id = p_payment and revoked_at is null;

  insert into public.payment_receipt_links (workspace_id, payment_id, token_hash, expires_at, created_by)
  values (v_payment.workspace_id, p_payment, sha256(convert_to(p_token, 'UTF8')),
          now() + (p_expires_in_days || ' days')::interval, auth.uid())
  returning * into v_link;

  perform app.log_audit(v_payment.workspace_id, 'receipt_link.created', 'payment', p_payment,
                        'Enlace de recibo creado', jsonb_build_object('expires_at', v_link.expires_at));

  return jsonb_build_object('created', true, 'expires_at', v_link.expires_at);
end;
$$;

create or replace function public.revoke_payment_receipt_link(p_payment uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_payment public.payments;
  v_count integer;
begin
  select * into v_payment from public.payments where id = p_payment;
  if v_payment.id is null then
    raise exception 'not_found|No hemos encontrado ese pago.' using errcode = 'AP001';
  end if;
  perform app.require_owner(v_payment.workspace_id);

  update public.payment_receipt_links
     set revoked_at = now(), revoked_by = auth.uid()
   where payment_id = p_payment and revoked_at is null;
  get diagnostics v_count = row_count;

  if v_count > 0 then
    perform app.log_audit(v_payment.workspace_id, 'receipt_link.revoked', 'payment', p_payment, 'Enlace de recibo revocado');
  end if;

  return jsonb_build_object('revoked', v_count);
end;
$$;

revoke all on function public.create_payment_receipt_link(uuid, text, integer) from public, anon;
revoke all on function public.revoke_payment_receipt_link(uuid) from public, anon;
grant execute on function public.create_payment_receipt_link(uuid, text, integer) to authenticated, service_role;
grant execute on function public.revoke_payment_receipt_link(uuid) to authenticated, service_role;


-- ---------------------------------------------------------------------------
-- Leer el recibo. Dos puertas, un solo contenido.
--
-- Por token: sin sesión. El token ES la autorización, así que esta función no
-- pregunta por `auth.uid()` — y por eso NO se concede a `anon` ni a
-- `authenticated`: sólo la alcanza el servidor con el rol de servicio, que es
-- quien comprueba el token. Así se mantiene la regla de que nada de esta base
-- es invocable por `anon`.
--
-- Por sesión: el CLIENTE ve el recibo de sus propios pagos sin necesitar
-- ningún enlace, y el OWNER el de los suyos.
-- ---------------------------------------------------------------------------
create or replace function public.receipt_by_token(p_token text) returns jsonb
    language plpgsql volatile security definer
    set search_path to ''
    as $$
declare
  v_link public.payment_receipt_links;
begin
  -- Un token corto no es un token: se responde lo mismo que a uno inventado.
  if length(coalesce(p_token, '')) < 32 then
    return jsonb_build_object('found', false, 'reason', 'unknown');
  end if;

  select * into v_link
  from public.payment_receipt_links
  where token_hash = sha256(convert_to(p_token, 'UTF8'));

  if v_link.id is null then
    return jsonb_build_object('found', false, 'reason', 'unknown');
  end if;
  if v_link.revoked_at is not null then
    return jsonb_build_object('found', false, 'reason', 'revoked');
  end if;
  if v_link.expires_at <= now() then
    return jsonb_build_object('found', false, 'reason', 'expired');
  end if;

  update public.payment_receipt_links
     set last_viewed_at = now(), view_count = view_count + 1
   where id = v_link.id;

  return app.receipt_payload(v_link.payment_id) || jsonb_build_object('found', true);
end;
$$;

revoke all on function public.receipt_by_token(text) from public, anon, authenticated;
grant execute on function public.receipt_by_token(text) to service_role;

create or replace function public.payment_receipt(p_payment uuid) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_payment public.payments;
  v_allowed boolean;
begin
  select * into v_payment from public.payments where id = p_payment;
  if v_payment.id is null then
    return jsonb_build_object('found', false, 'reason', 'unknown');
  end if;

  select app.is_owner(v_payment.workspace_id)
         or exists (select 1 from public.agreements a
                     where a.id = v_payment.agreement_id and a.client_user_id = auth.uid())
    into v_allowed;

  if not v_allowed then
    raise exception 'forbidden|No tienes permiso para ver esto.' using errcode = 'AP001';
  end if;

  return app.receipt_payload(p_payment) || jsonb_build_object('found', true);
end;
$$;

revoke all on function public.payment_receipt(uuid) from public, anon;
grant execute on function public.payment_receipt(uuid) to authenticated, service_role;


-- ---------------------------------------------------------------------------
-- El aviso al CLIENTE entra en el trabajo que ya corre cada mañana (07:00,
-- pg_cron). No hace falta un cron nuevo.
-- ---------------------------------------------------------------------------
create or replace function public.run_notification_jobs() returns integer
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
    v_today := (now() at time zone v_owner.timezone)::date;
    v_previous_month := (date_trunc('month', v_today::timestamp) - interval '1 month')::date;

    for v_row in
      select bp.id, bp.starts_on, bp.ends_on, bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
      from public.billing_periods bp
      join public.weekly_reports wr on wr.billing_period_id = bp.id
      join public.agreements a on a.id = bp.agreement_id
      where bp.workspace_id = v_owner.workspace_id
        and bp.voided_at is null
        and a.status = 'ACTIVE'
        and wr.published_version_id is not null
        and bp.ends_on < v_today
        and bp.amount_due_minor > app.period_allocated(bp.id)
    loop
      insert into public.notifications (
        workspace_id, user_id, type, actor_type, entity_type, entity_id, payload, deep_link, dedupe_key
      )
      values (
        v_owner.workspace_id, v_owner.user_id, 'PAYMENT_OVERDUE', 'SYSTEM',
        'billing_period', v_row.id,
        jsonb_build_object('outstanding_minor', v_row.outstanding, 'starts_on', v_row.starts_on, 'ends_on', v_row.ends_on),
        '/semanas/' || v_row.id,
        'PAYMENT_OVERDUE:' || v_row.id || ':' || to_char(v_today, 'IYYY-IW')
      )
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
    end loop;

    for v_row in
      select bp.id, bp.starts_on, bp.ends_on
      from public.billing_periods bp
      left join public.weekly_reports wr on wr.billing_period_id = bp.id
      where bp.workspace_id = v_owner.workspace_id
        and bp.voided_at is null
        and bp.ends_on < v_today
        and (wr.id is null or wr.published_version_id is null)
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
    for v_client in
      select m.workspace_id, m.user_id, w.timezone, a.id as agreement_id
      from public.memberships m
      join public.workspaces w on w.id = m.workspace_id
      join public.agreements a on a.workspace_id = m.workspace_id and a.client_user_id = m.user_id
      where m.role = 'CLIENT' and m.status = 'ACTIVE' and a.status = 'ACTIVE'
    loop
      v_today := (now() at time zone v_client.timezone)::date;

      for v_row in
        select bp.id, bp.starts_on, bp.ends_on,
               bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
        from public.billing_periods bp
        where bp.workspace_id = v_client.workspace_id
          and bp.agreement_id = v_client.agreement_id
          and bp.voided_at is null
          and bp.ends_on < v_today
          and v_today - bp.ends_on <= 7
          and bp.amount_due_minor > app.period_allocated(bp.id)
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

revoke all on function public.run_notification_jobs() from public, anon, authenticated;
grant execute on function public.run_notification_jobs() to service_role;


-- ---------------------------------------------------------------------------
-- El push del aviso que nace en el cron.
--
-- `pushRecentNotifications` sólo existe detrás de una Server Action: un aviso
-- creado por pg_cron no tiene ninguna, así que nadie lo enviaría. Estas dos
-- piezas lo resuelven sin abrir camino nuevo: una marca de enviado, y una
-- función que RECLAMA las filas al seleccionarlas. El `update … returning`
-- con `for update skip locked` hace que dos ejecuciones simultáneas no puedan
-- llevarse la misma fila, así que el push hereda la idempotencia que el aviso
-- ya tenía por `notifications_dedupe`.
-- ---------------------------------------------------------------------------
alter table public.notifications add column if not exists pushed_at timestamp with time zone;

create index if not exists notifications_pending_push on public.notifications using btree (created_at)
  where (pushed_at is null and read_at is null);

create or replace function public.claim_notifications_to_push(p_types text[])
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

revoke all on function public.claim_notifications_to_push(text[]) from public, anon, authenticated;
grant execute on function public.claim_notifications_to_push(text[]) to service_role;


create or replace function app.schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select 'v1.5-2026-09-19';
$$;
