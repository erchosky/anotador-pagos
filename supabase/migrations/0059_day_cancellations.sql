-- 0059 · Días cancelados, y una cuota anulada que ya no resucita
--
-- Días cancelados. El OWNER decide no cobrar unos días concretos (estaba
-- enfermo, de viaje…): elige desde y hasta, la base de datos reparte esos
-- días entre las cuotas que tocan y sugiere, cuota a cuota, la parte
-- proporcional; el OWNER puede escribir otro importe. Nada cambia hasta que
-- el CLIENTE firma el ticket, igual que firma un pago: entonces, y en la
-- misma transacción, cada cuota rebaja su importe (`amount_due_minor`) y
-- anota lo cancelado (`cancelled_minor`). Si una cuota ya tenía más dinero
-- del que ahora debe, lo que sobra pasa a la siguiente cuota pendiente, y si
-- no hay ninguna queda como crédito del pago. El OWNER puede retirar un ticket
-- sin firmar; uno firmado solo se anula con un motivo, y entonces las cuotas
-- vuelven a deber lo de antes. Nada se borra.
--
-- Rebajar `amount_due_minor` en vez de restar en cada lectura es a propósito:
-- las cuarenta lecturas que ya saben lo que se debe siguen sabiéndolo sin
-- tocar ninguna. Una cuota cancelada entera debe 0 € y su estado es
-- CANCELLED.
--
-- Arreglos de la auditoría del 2026-09-24 que viajan con esto:
--   A1  `ensure_billing_periods` ya no crea otra vez una cuota anulada: basta
--       con que exista una fila en esas fechas, viva o no.
--   M1  las pausas silencian los avisos (BR-23);
--       y una cuota con días cancelados pendientes de firma, también.
--   M2  el OWNER recibe el aviso de cuota vencida aunque no haya informe
--       publicado, como el CLIENTE.
--   M3  ni «semana sin publicar» por una cuota saldada con el histórico o
--       cancelada entera.
--   El resumen de auditoría del cambio de tarifa decía el mes en inglés.

set check_function_bodies = off;

-- ── Tipos ───────────────────────────────────────────────────────────────
alter type public.billing_period_status add value if not exists 'CANCELLED';
alter type public.notification_type add value if not exists 'DAY_CANCELLATION_REQUESTED';
alter type public.notification_type add value if not exists 'DAY_CANCELLATION_CONFIRMED';
alter type public.notification_type add value if not exists 'DAY_CANCELLATION_ANNULLED';

-- ── La cuota puede llegar a deber 0 € ────────────────────────────────────
alter table public.billing_periods
  add column if not exists cancelled_minor bigint default 0 not null;

alter table public.billing_periods drop constraint if exists billing_periods_amount_due_minor_check;
alter table public.billing_periods
  add constraint billing_periods_amount_due_minor_check check (((amount_due_minor)::bigint >= 0));
alter table public.billing_periods drop constraint if exists billing_periods_cancelled_minor_check;
alter table public.billing_periods
  add constraint billing_periods_cancelled_minor_check check ((cancelled_minor >= 0));

comment on column public.billing_periods.cancelled_minor is 'What signed day cancellations took off this installment (0059); amount_due_minor + cancelled_minor is what it owed before.';

create or replace function app.billing_status(p_due bigint, p_allocated bigint, p_voided_at timestamp with time zone) returns billing_period_status
    language sql immutable
    set search_path to ''
    as $$
  select case
    when p_voided_at is not null then 'VOID'
    -- Nothing owed and nothing received: every day of it was cancelled (0059).
    when p_due <= 0 and p_allocated <= 0 then 'CANCELLED'
    when p_allocated <= 0 then 'PENDING'
    when p_allocated < p_due then 'PARTIAL'
    when p_allocated = p_due then 'PAID'
    else 'OVERPAID'
  end::public.billing_period_status;
$$;

-- ── Las tablas ───────────────────────────────────────────────────────────
create table if not exists public.day_cancellations (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    agreement_id uuid not null,
    client_user_id uuid not null,
    starts_on date not null,
    ends_on date not null,
    amount_minor public.money_minor not null,
    reason text not null,
    statement_text text not null,
    expires_at timestamp with time zone not null,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    client_viewed_at timestamp with time zone,
    withdrawn_at timestamp with time zone,
    withdrawn_by uuid,
    withdraw_reason text,
    confirmed_at timestamp with time zone,
    signature_storage_path text,
    signature_mime_type text,
    signature_size_bytes bigint,
    signature_sha256 bytea,
    annulled_at timestamp with time zone,
    annulled_by uuid,
    annul_reason text,
    constraint day_cancellations_pkey primary key (id),
    constraint day_cancellations_range check ((starts_on <= ends_on)),
    constraint day_cancellations_amount_minor_check check (((amount_minor)::bigint > 0)),
    constraint day_cancellations_reason_check check (((length(btrim(reason)) >= 1) and (length(reason) <= 280))),
    constraint day_cancellations_withdraw_reason_check check (((withdraw_reason is null) or (length(withdraw_reason) <= 500))),
    constraint day_cancellations_annul_reason_check check (((annul_reason is null) or ((length(btrim(annul_reason)) >= 1) and (length(annul_reason) <= 500)))),
    constraint day_cancellations_withdrawn_consistency check (((withdrawn_at is null) = (withdrawn_by is null))),
    constraint day_cancellations_signature_consistency check ((((confirmed_at is null) = (signature_storage_path is null)) and ((confirmed_at is null) = (signature_mime_type is null)) and ((confirmed_at is null) = (signature_size_bytes is null)))),
    constraint day_cancellations_signature_size_check check (((signature_size_bytes is null) or (signature_size_bytes > 0))),
    constraint day_cancellations_annul_consistency check ((((annulled_at is null) = (annulled_by is null)) and ((annulled_at is null) = (annul_reason is null)))),
    constraint day_cancellations_annul_needs_signature check (((annulled_at is null) or (confirmed_at is not null))),
    constraint day_cancellations_withdrawn_or_signed check ((not ((withdrawn_at is not null) and (confirmed_at is not null)))),
    constraint day_cancellations_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict,
    constraint day_cancellations_agreement_id_fkey foreign key (agreement_id) references public.agreements(id) on delete restrict,
    constraint day_cancellations_client_user_id_fkey foreign key (client_user_id) references public.profiles(id) on delete restrict,
    constraint day_cancellations_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict,
    constraint day_cancellations_withdrawn_by_fkey foreign key (withdrawn_by) references public.profiles(id) on delete restrict,
    constraint day_cancellations_annulled_by_fkey foreign key (annulled_by) references public.profiles(id) on delete restrict
);

comment on table public.day_cancellations is 'Days the OWNER decided not to charge (0059). A ticket the CLIENT signs; only a signed one lowers the installments it names.';

create index if not exists day_cancellations_agreement on public.day_cancellations using btree (agreement_id, starts_on);
create index if not exists day_cancellations_client on public.day_cancellations using btree (client_user_id, created_at desc);
create index if not exists day_cancellations_workspace_id_fk on public.day_cancellations using btree (workspace_id);
create index if not exists day_cancellations_created_by_fk on public.day_cancellations using btree (created_by);
create index if not exists day_cancellations_withdrawn_by_fk on public.day_cancellations using btree (withdrawn_by);
create index if not exists day_cancellations_annulled_by_fk on public.day_cancellations using btree (annulled_by);

create table if not exists public.day_cancellation_lines (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    cancellation_id uuid not null,
    billing_period_id uuid not null,
    days_from date not null,
    days_to date not null,
    period_amount_due_minor public.money_minor not null,
    amount_minor public.money_minor not null,
    "position" integer not null,
    constraint day_cancellation_lines_pkey primary key (id),
    constraint day_cancellation_lines_unique unique (cancellation_id, billing_period_id),
    constraint day_cancellation_lines_range check ((days_from <= days_to)),
    constraint day_cancellation_lines_amount_minor_check check (((amount_minor)::bigint > 0)),
    constraint day_cancellation_lines_position_check check (("position" >= 0)),
    constraint day_cancellation_lines_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict,
    constraint day_cancellation_lines_cancellation_id_fkey foreign key (cancellation_id) references public.day_cancellations(id) on delete restrict,
    constraint day_cancellation_lines_billing_period_id_fkey foreign key (billing_period_id) references public.billing_periods(id) on delete restrict
);

create index if not exists day_cancellation_lines_period on public.day_cancellation_lines using btree (billing_period_id);
create index if not exists day_cancellation_lines_workspace_id_fk on public.day_cancellation_lines using btree (workspace_id);

-- ── Qué se puede cambiar de un ticket, y cuándo ──────────────────────────
create or replace function app.guard_day_cancellation() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'cancellation_immutable|Un ticket de días cancelados no se borra.' using errcode = 'AP007';
  end if;

  -- What the CLIENT is asked to sign never changes once asked.
  if new.workspace_id is distinct from old.workspace_id
     or new.agreement_id is distinct from old.agreement_id
     or new.client_user_id is distinct from old.client_user_id
     or new.starts_on is distinct from old.starts_on
     or new.ends_on is distinct from old.ends_on
     or new.amount_minor is distinct from old.amount_minor
     or new.reason is distinct from old.reason
     or new.statement_text is distinct from old.statement_text
     or new.expires_at is distinct from old.expires_at
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
  then
    raise exception 'cancellation_immutable|Los datos de un ticket de días cancelados no se pueden cambiar. Retíralo y crea otro.'
      using errcode = 'AP007';
  end if;

  -- Each outcome is written once: withdrawn, signed, annulled.
  if (old.withdrawn_at is not null and (new.withdrawn_at, new.withdrawn_by, new.withdraw_reason) is distinct from (old.withdrawn_at, old.withdrawn_by, old.withdraw_reason))
     or (old.confirmed_at is not null and (new.confirmed_at, new.signature_storage_path, new.signature_mime_type, new.signature_size_bytes, new.signature_sha256)
                                          is distinct from (old.confirmed_at, old.signature_storage_path, old.signature_mime_type, old.signature_size_bytes, old.signature_sha256))
     or (old.annulled_at is not null and (new.annulled_at, new.annulled_by, new.annul_reason) is distinct from (old.annulled_at, old.annulled_by, old.annul_reason))
  then
    raise exception 'cancellation_immutable|Un ticket de días cancelados no se reescribe.' using errcode = 'AP007';
  end if;

  return new;
end;
$$;

create or replace function app.guard_day_cancellation_lines() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  raise exception 'cancellation_immutable|Las cuotas de un ticket de días cancelados no se pueden cambiar.' using errcode = 'AP007';
end;
$$;

drop trigger if exists day_cancellations_guard on public.day_cancellations;
create trigger day_cancellations_guard before delete or update on public.day_cancellations for each row execute function app.guard_day_cancellation();
drop trigger if exists day_cancellation_lines_guard on public.day_cancellation_lines;
create trigger day_cancellation_lines_guard before delete or update on public.day_cancellation_lines for each row execute function app.guard_day_cancellation_lines();
drop trigger if exists day_cancellations_operational_mode on public.day_cancellations;
create trigger day_cancellations_operational_mode before insert or delete or update on public.day_cancellations for each statement execute function app.guard_operational_mode();
drop trigger if exists day_cancellation_lines_operational_mode on public.day_cancellation_lines;
create trigger day_cancellation_lines_operational_mode before insert or delete or update on public.day_cancellation_lines for each statement execute function app.guard_operational_mode();

-- ── Estado, derivado, nunca guardado ─────────────────────────────────────
create or replace function app.day_cancellation_status(p_withdrawn_at timestamp with time zone, p_confirmed_at timestamp with time zone, p_annulled_at timestamp with time zone, p_expires_at timestamp with time zone) returns text
    language sql stable
    set search_path to ''
    as $$
  select case
    when p_annulled_at is not null then 'ANNULLED'
    when p_confirmed_at is not null then 'CONFIRMED'
    when p_withdrawn_at is not null then 'WITHDRAWN'
    when p_expires_at < now() then 'EXPIRED'
    else 'PENDING'
  end;
$$;

-- Days of this installment waiting for the CLIENT's signature: no overdue
-- notice goes out for it meanwhile.
create or replace function app.period_has_pending_cancellation(p_period uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1
    from public.day_cancellation_lines l
    join public.day_cancellations c on c.id = l.cancellation_id
    where l.billing_period_id = p_period
      and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) = 'PENDING'
  );
$$;

-- The last day a cancellation of this installment stopped holding back its
-- overdue notice (withdrawn, expired or annulled), so the notice can go out
-- in its usual window after that instead of never.
create or replace function app.period_cancellation_released_on(p_period uuid, p_timezone text) returns date
    language sql stable security definer
    set search_path to ''
    as $$
  select max((case app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at)
                when 'WITHDRAWN' then c.withdrawn_at
                when 'EXPIRED' then c.expires_at
                when 'ANNULLED' then c.annulled_at
              end at time zone p_timezone)::date)
  from public.day_cancellation_lines l
  join public.day_cancellations c on c.id = l.cancellation_id
  where l.billing_period_id = p_period;
$$;

-- ── El reparto de unos días entre sus cuotas ─────────────────────────────
-- Which installments the days touch, how many days of each, and how much of
-- each could be cancelled. No authorisation here: the callers check it.
create or replace function app.day_cancellation_plan(p_agreement uuid, p_starts_on date, p_ends_on date, p_exclude uuid default null) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_period record;
  v_cursor date := p_starts_on;
  v_lines jsonb := '[]'::jsonb;
  v_days integer;
  v_period_days integer;
  v_original bigint;
  v_reserved bigint;
  v_available bigint;
  v_suggested bigint;
  v_historical bigint;
  v_total bigint := 0;
begin
  if p_starts_on is null or p_ends_on is null or p_starts_on > p_ends_on then
    raise exception 'invalid_range|El primer día tiene que ser anterior o igual al último.' using errcode = 'AP003';
  end if;
  if p_ends_on - p_starts_on > 92 then
    raise exception 'range_too_long|Como mucho se pueden cancelar tres meses de una vez.' using errcode = 'AP003';
  end if;

  if exists (
    select 1 from public.day_cancellations c
    where c.agreement_id = p_agreement
      and (p_exclude is null or c.id <> p_exclude)
      and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) in ('PENDING', 'CONFIRMED')
      and daterange(c.starts_on, c.ends_on, '[]') && daterange(p_starts_on, p_ends_on, '[]')
  ) then
    raise exception 'cancellation_overlaps|Ya hay días cancelados, o pendientes de firma, en esas fechas.' using errcode = 'AP004';
  end if;

  for v_period in
    select bp.id, bp.starts_on, bp.ends_on, bp.amount_due_minor::bigint as due, bp.cancelled_minor,
           app.period_allocated(bp.id) as allocated
    from public.billing_periods bp
    where bp.agreement_id = p_agreement
      and bp.voided_at is null
      and bp.starts_on <= p_ends_on and bp.ends_on >= p_starts_on
    order by bp.starts_on
  loop
    if v_period.starts_on > v_cursor then
      exit;
    end if;

    v_days := least(v_period.ends_on, p_ends_on) - greatest(v_period.starts_on, p_starts_on) + 1;
    v_period_days := v_period.ends_on - v_period.starts_on + 1;
    v_original := v_period.due + v_period.cancelled_minor;

    -- Another ticket still waiting for a signature has a claim on this installment too.
    select coalesce(sum(l.amount_minor), 0) into v_reserved
    from public.day_cancellation_lines l
    join public.day_cancellations c on c.id = l.cancellation_id
    where l.billing_period_id = v_period.id
      and (p_exclude is null or c.id <> p_exclude)
      and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) = 'PENDING';

    -- Money settled from the history (settle_history) cannot be moved to
    -- another installment, so only what it left unpaid can be cancelled.
    select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)
      into v_historical
    from public.payment_allocations pa
    join public.payments p on p.id = pa.payment_id
    where pa.billing_period_id = v_period.id and p.status = 'RECORDED' and p.historical;

    v_available := greatest(v_period.due - v_reserved - v_historical, 0);
    v_suggested := least(v_available, round(v_original * v_days::numeric / v_period_days)::bigint);

    v_lines := v_lines || jsonb_build_object(
      'billing_period_id', v_period.id,
      'starts_on', v_period.starts_on,
      'ends_on', v_period.ends_on,
      'days_from', greatest(v_period.starts_on, p_starts_on),
      'days_to', least(v_period.ends_on, p_ends_on),
      'days', v_days,
      'period_days', v_period_days,
      'amount_due_minor', v_period.due,
      'cancelled_minor', v_period.cancelled_minor,
      'allocated_minor', v_period.allocated,
      'historical_minor', v_historical,
      'available_minor', v_available,
      'suggested_minor', v_suggested
    );
    v_total := v_total + v_suggested;
    v_cursor := v_period.ends_on + 1;
  end loop;

  if v_cursor <= p_ends_on then
    raise exception 'days_not_billed|Alguno de esos días no tiene cuota: un mes que aún no ha empezado, una pausa o una cuota anulada. Para meses que todavía no han empezado, usa una pausa.'
      using errcode = 'AP004';
  end if;

  return jsonb_build_object(
    'starts_on', p_starts_on,
    'ends_on', p_ends_on,
    'days', p_ends_on - p_starts_on + 1,
    'lines', v_lines,
    'suggested_minor', v_total
  );
end;
$$;

create or replace function app.describe_days(p_starts_on date, p_ends_on date) returns text
    language sql immutable
    set search_path to ''
    as $$
  select case
    when p_starts_on = p_ends_on then format('el día %s', to_char(p_starts_on, 'DD/MM/YYYY'))
    else format('los días del %s al %s', to_char(p_starts_on, 'DD/MM/YYYY'), to_char(p_ends_on, 'DD/MM/YYYY'))
  end;
$$;

create or replace function app.euros(p_minor bigint) returns text
    language sql immutable
    set search_path to ''
    as $$
  select replace(to_char(p_minor / 100.0, 'FM999999990.00'), '.', ',');
$$;

create or replace function public.day_cancellation_preview(p_agreement uuid, p_starts_on date, p_ends_on date) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
begin
  select workspace_id into v_workspace from public.agreements where id = p_agreement;
  if v_workspace is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_workspace);
  return app.day_cancellation_plan(p_agreement, p_starts_on, p_ends_on);
end;
$$;

-- ── Pedir la firma ───────────────────────────────────────────────────────
create or replace function public.request_day_cancellation(p_agreement uuid, p_starts_on date, p_ends_on date, p_reason text, p_lines jsonb default null, p_expires_in_days integer default 14) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_plan jsonb;
  v_plan_line jsonb;
  v_item jsonb;
  v_amount bigint;
  v_lines jsonb := '[]'::jsonb;
  v_total bigint := 0;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_owner_name text;
  v_statement text;
  v_id uuid;
  v_position integer := 0;
begin
  select * into v_agreement from public.agreements where id = p_agreement;
  if v_agreement.id is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_agreement.workspace_id);

  if v_agreement.client_user_id is null then
    raise exception 'no_client|Todavía no hay ningún cliente en el acuerdo.' using errcode = 'AP004';
  end if;
  if length(v_reason) < 1 then
    raise exception 'reason_required|Escribe el motivo: es lo que verá el cliente en el ticket.' using errcode = 'AP003';
  end if;
  if length(v_reason) > 280 then
    raise exception 'reason_too_long|El motivo no puede pasar de 280 caracteres.' using errcode = 'AP003';
  end if;
  if p_expires_in_days is null or p_expires_in_days < 1 or p_expires_in_days > 60 then
    raise exception 'invalid_expiry|La caducidad debe estar entre 1 y 60 días.' using errcode = 'AP003';
  end if;

  v_plan := app.day_cancellation_plan(p_agreement, p_starts_on, p_ends_on);

  -- The amounts: the OWNER's, installment by installment, or the suggestion.
  for v_plan_line in select jsonb_array_elements(v_plan -> 'lines') loop
    if p_lines is null then
      v_amount := (v_plan_line ->> 'suggested_minor')::bigint;
    else
      select (item ->> 'amount_minor')::bigint into v_amount
      from jsonb_array_elements(p_lines) item
      where (item ->> 'billing_period_id')::uuid = (v_plan_line ->> 'billing_period_id')::uuid
      limit 1;
      v_amount := coalesce(v_amount, 0);
    end if;

    if v_amount < 0 then
      raise exception 'invalid_amount|Los importes no pueden ser negativos.' using errcode = 'AP003';
    end if;
    if v_amount > (v_plan_line ->> 'available_minor')::bigint then
      raise exception 'amount_exceeds_installment|En la cuota del % al % solo se pueden cancelar % €.',
        to_char((v_plan_line ->> 'starts_on')::date, 'DD/MM'), to_char((v_plan_line ->> 'ends_on')::date, 'DD/MM'),
        app.euros((v_plan_line ->> 'available_minor')::bigint)
        using errcode = 'AP003';
    end if;
    continue when v_amount = 0;

    v_lines := v_lines || (v_plan_line || jsonb_build_object('amount_minor', v_amount));
    v_total := v_total + v_amount;
  end loop;

  if p_lines is not null and exists (
    select 1 from jsonb_array_elements(p_lines) item
    where not exists (
      select 1 from jsonb_array_elements(v_plan -> 'lines') pl
      where (pl ->> 'billing_period_id') = (item ->> 'billing_period_id')
    )
  ) then
    raise exception 'period_not_in_range|Una de las cuotas no está entre esos días.' using errcode = 'AP003';
  end if;

  if v_total <= 0 then
    raise exception 'invalid_amount|El importe a cancelar tiene que ser mayor que cero.' using errcode = 'AP003';
  end if;

  select p.display_name into v_owner_name
  from public.memberships m
  join public.profiles p on p.id = m.user_id
  where m.workspace_id = v_agreement.workspace_id and m.role = 'OWNER' and m.status = 'ACTIVE'
  limit 1;

  v_statement := format('Confirmo que %s no me cobra %s, un total de %s €. Motivo: %s',
                        coalesce(v_owner_name, 'la otra parte'), app.describe_days(p_starts_on, p_ends_on),
                        app.euros(v_total), v_reason);

  insert into public.day_cancellations (
    workspace_id, agreement_id, client_user_id, starts_on, ends_on, amount_minor, reason,
    statement_text, expires_at, created_by
  )
  values (
    v_agreement.workspace_id, p_agreement, v_agreement.client_user_id, p_starts_on, p_ends_on, v_total, v_reason,
    v_statement, now() + (p_expires_in_days || ' days')::interval, auth.uid()
  )
  returning id into v_id;

  for v_item in select jsonb_array_elements(v_lines) loop
    insert into public.day_cancellation_lines (
      workspace_id, cancellation_id, billing_period_id, days_from, days_to, period_amount_due_minor, amount_minor, position
    )
    values (
      v_agreement.workspace_id, v_id, (v_item ->> 'billing_period_id')::uuid,
      (v_item ->> 'days_from')::date, (v_item ->> 'days_to')::date,
      (v_item ->> 'amount_due_minor')::bigint, (v_item ->> 'amount_minor')::bigint, v_position
    );
    v_position := v_position + 1;
  end loop;

  perform app.log_audit(
    v_agreement.workspace_id, 'day_cancellation.requested', 'day_cancellation', v_id,
    format('Días cancelados pendientes de firma: %s (%s €)', app.describe_days(p_starts_on, p_ends_on), app.euros(v_total)),
    jsonb_build_object('starts_on', p_starts_on, 'ends_on', p_ends_on, 'amount_minor', v_total,
                       'reason', v_reason, 'lines', v_lines)
  );

  insert into public.notifications (
    workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link
  )
  values (
    v_agreement.workspace_id, v_agreement.client_user_id, 'DAY_CANCELLATION_REQUESTED', auth.uid(),
    'day_cancellation', v_id,
    jsonb_build_object('amount_minor', v_total, 'starts_on', p_starts_on, 'ends_on', p_ends_on),
    '/cliente/dias-cancelados/' || v_id::text
  );

  return jsonb_build_object('cancellation_id', v_id, 'amount_minor', v_total, 'lines', v_position);
end;
$$;

-- ── Firmar ───────────────────────────────────────────────────────────────
create or replace function public.confirm_day_cancellation(p_cancellation uuid, p_signature_upload uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_cancellation public.day_cancellations;
  v_status text;
  v_signature public.storage_uploads;
  v_line record;
  v_period public.billing_periods;
  v_excess bigint;
  v_allocation record;
  v_take bigint;
  v_freed jsonb := '{}'::jsonb;
  v_payment record;
  v_remaining bigint;
  v_target record;
  v_moved bigint := 0;
  v_credit bigint := 0;
  v_revoked integer := 0;
begin
  select * into v_cancellation from public.day_cancellations where id = p_cancellation for update;
  if v_cancellation.id is null then
    raise exception 'cancellation_not_found|No hemos encontrado ese ticket.' using errcode = 'AP002';
  end if;
  if auth.uid() is null or auth.uid() <> v_cancellation.client_user_id
     or not app.is_client(v_cancellation.workspace_id) then
    raise exception 'not_your_cancellation|Solo la persona a la que va dirigido puede firmar este ticket.' using errcode = 'AP001';
  end if;

  v_status := app.day_cancellation_status(v_cancellation.withdrawn_at, v_cancellation.confirmed_at,
                                          v_cancellation.annulled_at, v_cancellation.expires_at);
  if v_status in ('CONFIRMED', 'ANNULLED') then
    raise exception 'already_confirmed|Este ticket ya estaba firmado.' using errcode = 'AP004';
  end if;
  if v_status = 'WITHDRAWN' then
    raise exception 'cancellation_withdrawn|Este ticket se ha retirado y ya no se puede firmar.' using errcode = 'AP004';
  end if;
  if v_status = 'EXPIRED' then
    raise exception 'cancellation_expired|Este ticket ha caducado. Pide uno nuevo.' using errcode = 'AP004';
  end if;

  -- Every installment of the agreement, in one deterministic order (0050):
  -- the ones losing money and the ones that may receive it.
  perform 1 from public.billing_periods bp
   where bp.agreement_id = v_cancellation.agreement_id
   order by bp.starts_on, bp.id
     for update;

  v_signature := app.consume_upload_ticket(p_signature_upload, 'SIGNATURE', v_cancellation.workspace_id, 'confirm_day_cancellation');

  for v_line in
    select l.* from public.day_cancellation_lines l
    where l.cancellation_id = p_cancellation
    order by l.position
  loop
    select * into v_period from public.billing_periods where id = v_line.billing_period_id;
    if v_period.voided_at is not null or v_period.amount_due_minor < v_line.amount_minor then
      raise exception 'cancellation_stale|Las cuotas han cambiado desde que se creó este ticket. Pide uno nuevo.'
        using errcode = 'AP004';
    end if;

    update public.billing_periods
       set amount_due_minor = amount_due_minor - v_line.amount_minor,
           cancelled_minor = cancelled_minor + v_line.amount_minor
     where id = v_period.id;

    -- What the installment now holds beyond what it owes moves on, newest
    -- payment first; history money never moves (the plan kept it out).
    v_excess := app.period_allocated(v_period.id) - (v_period.amount_due_minor - v_line.amount_minor);
    if v_excess > 0 then
      for v_allocation in
        select pa.id, pa.payment_id,
               pa.amount_minor - coalesce((
                 select sum(r.amount_minor) from public.payment_allocations r
                 where r.reverses_allocation_id = pa.id
               ), 0) as remaining
        from public.payment_allocations pa
        join public.payments p on p.id = pa.payment_id
        where pa.billing_period_id = v_period.id and pa.kind = 'ALLOCATION'
          and p.status = 'RECORDED' and not p.historical
        order by p.paid_at desc, pa.created_at desc
      loop
        exit when v_excess <= 0;
        continue when v_allocation.remaining <= 0;
        v_take := least(v_excess, v_allocation.remaining);

        insert into public.payment_allocations (
          workspace_id, payment_id, billing_period_id, kind, reverses_allocation_id, amount_minor, created_by
        )
        values (
          v_cancellation.workspace_id, v_allocation.payment_id, v_period.id, 'REVERSAL', v_allocation.id, v_take, auth.uid()
        );

        v_freed := jsonb_set(v_freed, array[v_allocation.payment_id::text],
                             to_jsonb(coalesce((v_freed ->> v_allocation.payment_id::text)::bigint, 0) + v_take));
        v_excess := v_excess - v_take;
      end loop;

      if v_excess > 0 then
        raise exception 'historical_covered|Esa cuota se pagó con dinero del histórico y no se puede mover. Pide un ticket nuevo por lo que queda pendiente.'
          using errcode = 'AP004';
      end if;
    end if;

    update public.billing_periods bp
       set status = app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at)
     where bp.id = v_period.id;
  end loop;

  -- The freed money goes to the oldest installment still owing, as
  -- auto-allocation would have placed it; whatever finds none stays as credit.
  for v_payment in
    select key::uuid as payment_id, value::bigint as amount
    from jsonb_each_text(v_freed)
    order by key
  loop
    v_remaining := v_payment.amount;
    for v_target in
      select bp.id, bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
      from public.billing_periods bp
      where bp.agreement_id = v_cancellation.agreement_id and bp.voided_at is null
      order by bp.starts_on
    loop
      exit when v_remaining <= 0;
      continue when v_target.outstanding <= 0;
      v_take := least(v_remaining, v_target.outstanding);
      insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor, created_by)
      values (v_cancellation.workspace_id, v_payment.payment_id, v_target.id, v_take, auth.uid());
      v_remaining := v_remaining - v_take;
      v_moved := v_moved + v_take;
    end loop;
    v_credit := v_credit + v_remaining;

    -- A pending payment confirmation that described the old split can no longer be signed.
    with closed as (
      update public.payment_confirmation_requests r
         set revoked_at = now(), revoked_by = coalesce(r.created_by, auth.uid()),
             revoke_reason = 'Reparto del pago cambiado por días cancelados'
       where r.payment_id = v_payment.payment_id and r.revoked_at is null
         and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id)
         and not app.confirmation_matches_allocations(r.id)
      returning r.id
    )
    select v_revoked + count(*) into v_revoked from closed;
  end loop;

  update public.day_cancellations
     set confirmed_at = now(),
         signature_storage_path = v_signature.storage_path,
         signature_mime_type = v_signature.mime_type,
         signature_size_bytes = v_signature.size_bytes,
         signature_sha256 = v_signature.sha256
   where id = p_cancellation;

  perform app.log_audit(
    v_cancellation.workspace_id, 'day_cancellation.confirmed', 'day_cancellation', p_cancellation,
    format('Días cancelados firmados por el cliente: %s (%s €)',
           app.describe_days(v_cancellation.starts_on, v_cancellation.ends_on), app.euros(v_cancellation.amount_minor)),
    jsonb_build_object('amount_minor', v_cancellation.amount_minor, 'moved_minor', v_moved,
                       'credit_minor', v_credit, 'freed', v_freed, 'confirmation_requests_revoked', v_revoked)
  );

  insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
  select v_cancellation.workspace_id, m.user_id, 'DAY_CANCELLATION_CONFIRMED', auth.uid(),
         'day_cancellation', p_cancellation,
         jsonb_build_object('amount_minor', v_cancellation.amount_minor,
                            'starts_on', v_cancellation.starts_on, 'ends_on', v_cancellation.ends_on),
         '/dias-cancelados/' || p_cancellation::text
  from public.memberships m
  where m.workspace_id = v_cancellation.workspace_id and m.role = 'OWNER' and m.status = 'ACTIVE';

  return jsonb_build_object('cancellation_id', p_cancellation, 'amount_minor', v_cancellation.amount_minor,
                            'moved_minor', v_moved, 'credit_minor', v_credit);
end;
$$;

-- ── Retirar (antes de la firma) y anular (después) ───────────────────────
create or replace function public.withdraw_day_cancellation(p_cancellation uuid, p_reason text default null) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_cancellation public.day_cancellations;
  v_status text;
begin
  select * into v_cancellation from public.day_cancellations where id = p_cancellation for update;
  if v_cancellation.id is null then
    raise exception 'cancellation_not_found|No hemos encontrado ese ticket.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_cancellation.workspace_id);

  v_status := app.day_cancellation_status(v_cancellation.withdrawn_at, v_cancellation.confirmed_at,
                                          v_cancellation.annulled_at, v_cancellation.expires_at);
  if v_status in ('CONFIRMED', 'ANNULLED') then
    raise exception 'cancellation_signed|El cliente ya lo ha firmado. Para deshacerlo, anúlalo con un motivo.' using errcode = 'AP004';
  end if;
  if v_status = 'WITHDRAWN' then
    raise exception 'already_withdrawn|Este ticket ya estaba retirado.' using errcode = 'AP004';
  end if;

  update public.day_cancellations
     set withdrawn_at = now(), withdrawn_by = auth.uid(), withdraw_reason = nullif(btrim(p_reason), '')
   where id = p_cancellation;

  perform app.log_audit(
    v_cancellation.workspace_id, 'day_cancellation.withdrawn', 'day_cancellation', p_cancellation,
    format('Ticket de días cancelados retirado sin firmar: %s', app.describe_days(v_cancellation.starts_on, v_cancellation.ends_on)),
    jsonb_build_object('reason', p_reason, 'was', v_status)
  );

  return jsonb_build_object('cancellation_id', p_cancellation, 'status', 'WITHDRAWN');
end;
$$;

create or replace function public.annul_day_cancellation(p_cancellation uuid, p_reason text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_cancellation public.day_cancellations;
  v_status text;
  v_line record;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select * into v_cancellation from public.day_cancellations where id = p_cancellation for update;
  if v_cancellation.id is null then
    raise exception 'cancellation_not_found|No hemos encontrado ese ticket.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_cancellation.workspace_id);

  v_status := app.day_cancellation_status(v_cancellation.withdrawn_at, v_cancellation.confirmed_at,
                                          v_cancellation.annulled_at, v_cancellation.expires_at);
  if v_status = 'ANNULLED' then
    raise exception 'already_annulled|Este ticket ya estaba anulado.' using errcode = 'AP004';
  end if;
  if v_status <> 'CONFIRMED' then
    raise exception 'cancellation_not_signed|Este ticket no está firmado; retíralo en lugar de anularlo.' using errcode = 'AP004';
  end if;
  if length(v_reason) < 1 then
    raise exception 'reason_required|Escribe por qué se anula: lo verá el cliente.' using errcode = 'AP003';
  end if;
  if length(v_reason) > 500 then
    raise exception 'reason_too_long|El motivo no puede pasar de 500 caracteres.' using errcode = 'AP003';
  end if;

  perform 1 from public.billing_periods bp
   where bp.id in (select l.billing_period_id from public.day_cancellation_lines l where l.cancellation_id = p_cancellation)
   order by bp.starts_on, bp.id
     for update;

  -- The installments owe again what the ticket took off; money that moved on
  -- when it was signed stays where it went.
  for v_line in
    select l.* from public.day_cancellation_lines l where l.cancellation_id = p_cancellation order by l.position
  loop
    update public.billing_periods bp
       set amount_due_minor = bp.amount_due_minor + v_line.amount_minor,
           cancelled_minor = bp.cancelled_minor - v_line.amount_minor
     where bp.id = v_line.billing_period_id;
    update public.billing_periods bp
       set status = app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at)
     where bp.id = v_line.billing_period_id;
  end loop;

  update public.day_cancellations
     set annulled_at = now(), annulled_by = auth.uid(), annul_reason = v_reason
   where id = p_cancellation;

  perform app.log_audit(
    v_cancellation.workspace_id, 'day_cancellation.annulled', 'day_cancellation', p_cancellation,
    format('Días cancelados anulados: %s vuelve a cobrarse (%s €)',
           app.describe_days(v_cancellation.starts_on, v_cancellation.ends_on), app.euros(v_cancellation.amount_minor)),
    jsonb_build_object('reason', v_reason, 'amount_minor', v_cancellation.amount_minor)
  );

  insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
  values (
    v_cancellation.workspace_id, v_cancellation.client_user_id, 'DAY_CANCELLATION_ANNULLED', auth.uid(),
    'day_cancellation', p_cancellation,
    jsonb_build_object('amount_minor', v_cancellation.amount_minor, 'starts_on', v_cancellation.starts_on,
                       'ends_on', v_cancellation.ends_on, 'reason', v_reason),
    '/cliente/dias-cancelados/' || p_cancellation::text
  );

  return jsonb_build_object('cancellation_id', p_cancellation, 'status', 'ANNULLED');
end;
$$;

-- ── mark_viewed conoce el ticket ─────────────────────────────────────────
create or replace function public.mark_viewed(p_kind text, p_id uuid) returns void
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

-- ── A1: una cuota anulada no se vuelve a crear ───────────────────────────
create or replace function public.ensure_billing_periods(p_workspace uuid default NULL::uuid, p_today date default NULL::date) returns integer
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid := coalesce(p_workspace, app.current_workspace());
  v_today date;
  v_agreement record;
  v_rate public.agreement_rates;
  v_month date;
  v_last_month date;
  v_inst record;
  v_created integer := 0;
begin
  if v_workspace is null then
    return 0;
  end if;

  -- Callers are either the OWNER or the scheduler (which runs as the table owner).
  if auth.uid() is not null then
    perform app.require_owner(v_workspace);
  end if;

  select coalesce(p_today, (now() at time zone w.timezone)::date)
    into v_today
  from public.workspaces w where w.id = v_workspace;

  -- `status` is authoritative: a PAUSED agreement owes nothing (BR-15, BR-21).
  for v_agreement in
    select * from public.agreements
    where workspace_id = v_workspace and status = 'ACTIVE'
  loop
    -- A month is owed as soon as it starts, so all four of its installments
    -- exist from its first day (the debt is monthly, the split is for paying).
    -- Months that have not started are a formula, not rows (BR-35).
    v_month := date_trunc('month', v_agreement.starts_on::timestamp)::date;
    v_last_month := date_trunc('month', least(coalesce(v_agreement.ends_on, v_today), v_today)::timestamp)::date;

    while v_month <= v_last_month loop
      for v_inst in
        select b.starts_on, b.ends_on
        from generate_series(1, 4) k
        cross join lateral app.installment_bounds(v_month, k) b
        order by b.starts_on
      loop
        -- Only installments inside the agreement are billable: one that starts
        -- before the agreement, overruns its end or overlaps a pause is skipped.
        -- An installment that exists at all, voided included, is never created
        -- again: a void is the OWNER's decision and must stick (0059).
        if v_inst.starts_on >= v_agreement.starts_on
           and (v_agreement.ends_on is null or v_inst.ends_on <= v_agreement.ends_on)
           and not app.week_is_paused(v_agreement.id, v_inst.starts_on, v_inst.ends_on)
           and not exists (
             select 1 from public.billing_periods bp
             where bp.agreement_id = v_agreement.id and bp.starts_on = v_inst.starts_on
           )
        then
          -- The rate of the month is the one in force on its first day.
          v_rate := app.rate_on(v_agreement.id, v_month);

          if v_rate.id is not null then
            insert into public.billing_periods (
              workspace_id, agreement_id, starts_on, ends_on,
              amount_due_minor, currency, rate_id, created_by
            )
            values (
              v_workspace, v_agreement.id, v_inst.starts_on, v_inst.ends_on,
              app.installment_amount(v_rate.amount_minor, app.installment_index(v_inst.starts_on)), v_rate.currency, v_rate.id, auth.uid()
            );
            v_created := v_created + 1;
          end if;
        end if;
      end loop;

      v_month := (v_month + interval '1 month')::date;
    end loop;
  end loop;

  if v_created > 0 then
    perform app.log_audit(
      v_workspace, 'period.generated', 'billing_period', null,
      format('%s cuotas generadas', v_created),
      jsonb_build_object('count', v_created),
      case when auth.uid() is null then 'SYSTEM' else 'USER' end::public.actor_type
    );
  end if;

  return v_created;
end;
$$;

-- ── La cobertura se salta una cuota cancelada entera ─────────────────────
create or replace function public.coverage_summary(p_agreement uuid) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_owner boolean;
  v_today date;
  v_this_month date;
  v_row record;
  v_paid_through date;
  v_next_pending jsonb;
  v_current jsonb;
  v_current_month jsonb;
  v_outstanding bigint := 0;
  v_upcoming bigint := 0;
  v_overpaid bigint := 0;
  v_credit bigint := 0;
  v_weeks integer := 0;
  v_paid integer := 0;
  v_partial integer := 0;
  v_due integer := 0;
  v_run_open boolean := true;
begin
  if not app.can_read_agreement(p_agreement) then
    raise exception 'forbidden|No tienes permiso para hacer esto.' using errcode = 'AP001';
  end if;
  select app.is_owner(a.workspace_id), (now() at time zone w.timezone)::date
    into v_owner, v_today
  from public.agreements a join public.workspaces w on w.id = a.workspace_id
  where a.id = p_agreement;
  v_this_month := date_trunc('month', v_today::timestamp)::date;

  for v_row in
    select bp.id, bp.starts_on, bp.ends_on, bp.amount_due_minor,
           al.net as allocated,
           app.billing_status(bp.amount_due_minor, al.net, bp.voided_at) as status
    from public.billing_periods bp
    cross join lateral (
      select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
      from public.payment_allocations pa
      join public.payments p on p.id = pa.payment_id
      where pa.billing_period_id = bp.id and p.status = 'RECORDED'
    ) al
    left join public.weekly_reports wr on wr.billing_period_id = bp.id
    where bp.agreement_id = p_agreement
      and bp.voided_at is null
      -- The CLIENT sees an installment once its month has started, has a
      -- publication or has money on it (`app.period_visible_to_client`, inline).
      and (v_owner or bp.month_key <= v_this_month or wr.published_version_id is not null or al.net <> 0)
    order by bp.starts_on
  loop
    -- Every day of it cancelled (0059): nothing owed, nothing to count, and
    -- it does not break the run of paid installments either.
    continue when v_row.status = 'CANCELLED';
    v_weeks := v_weeks + 1;
    if v_row.status in ('PAID', 'OVERPAID') then
      v_paid := v_paid + 1;
      v_overpaid := v_overpaid + greatest(v_row.allocated - v_row.amount_due_minor, 0);
      if v_run_open then
        v_paid_through := v_row.ends_on;
      end if;
    else
      v_run_open := false;
      if v_row.status = 'PARTIAL' then v_partial := v_partial + 1; end if;
      if v_row.ends_on < v_today then
        v_due := v_due + 1;
        v_outstanding := v_outstanding + (v_row.amount_due_minor - v_row.allocated);
        if v_next_pending is null then
          v_next_pending := jsonb_build_object(
            'id', v_row.id, 'starts_on', v_row.starts_on, 'ends_on', v_row.ends_on,
            'due_minor', v_row.amount_due_minor, 'allocated_minor', v_row.allocated,
            'outstanding_minor', v_row.amount_due_minor - v_row.allocated, 'status', v_row.status,
            'due_on', v_row.ends_on + 1
          );
        end if;
      else
        v_upcoming := v_upcoming + (v_row.amount_due_minor - v_row.allocated);
        if v_current is null and v_row.starts_on <= v_today then
          v_current := jsonb_build_object(
            'id', v_row.id, 'starts_on', v_row.starts_on, 'ends_on', v_row.ends_on,
            'due_minor', v_row.amount_due_minor, 'allocated_minor', v_row.allocated,
            'outstanding_minor', v_row.amount_due_minor - v_row.allocated, 'status', v_row.status,
            'due_on', v_row.ends_on + 1
          );
        end if;
      end if;
    end if;
  end loop;

  select coalesce(sum(p.amount_minor - al.net - rf.total), 0) into v_credit
  from public.payments p
  cross join lateral (
    select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
    from public.payment_allocations pa where pa.payment_id = p.id
  ) al
  cross join lateral (
    select coalesce(sum(r.amount_minor), 0)::bigint as total
    from public.payments r where r.parent_payment_id = p.id and r.kind = 'REFUND' and r.status = 'RECORDED'
  ) rf
  where p.agreement_id = p_agreement and p.status = 'RECORDED' and p.kind = 'PAYMENT' and not p.historical;

  -- The month in progress as one obligation (0054): its rate, what is paid, what is left.
  select jsonb_build_object(
           'month', v_this_month,
           'due_minor', coalesce(sum(bp.amount_due_minor), 0),
           'paid_minor', coalesce(sum(least(al.net, bp.amount_due_minor::bigint)), 0),
           'outstanding_minor', coalesce(sum(greatest(bp.amount_due_minor::bigint - al.net, 0)), 0),
           'cancelled_minor', coalesce(sum(bp.cancelled_minor), 0),
           'installments', count(*),
           'rate_minor', (select r.amount_minor from public.agreement_rates r where r.agreement_id = p_agreement and r.effective_from <= v_this_month and (r.effective_until is null or v_this_month < r.effective_until) limit 1)
         )
    into v_current_month
  from public.billing_periods bp
  cross join lateral (
    select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
    from public.payment_allocations pa
    join public.payments p on p.id = pa.payment_id
    where pa.billing_period_id = bp.id and p.status = 'RECORDED'
  ) al
  where bp.agreement_id = p_agreement and bp.voided_at is null and bp.month_key = v_this_month;

  return jsonb_build_object(
    'today', v_today,
    'weeks', v_weeks,
    'weeks_paid', v_paid,
    'weeks_partial', v_partial,
    'weeks_due', v_due,
    'paid_through', v_paid_through,
    'next_pending', v_next_pending,
    'current_week', v_current,
    'current_month', v_current_month,
    'outstanding_minor', v_outstanding,
    'upcoming_minor', v_upcoming,
    'overpaid_minor', v_overpaid,
    'credit_minor', v_credit
  );
end;
$$;

-- ── Salud del acuerdo: una cuota cancelada entera no es una cuota pagada ─
create or replace function public.agreement_health(p_workspace uuid) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_result jsonb;
begin
  perform app.require_owner(p_workspace);

  -- One aggregate per installment (the `app.period_allocated` expression),
  -- reused by every figure below, instead of four calls per row. An
  -- installment cancelled in full owes nothing and is left out (0059).
  with weeks as (
    select bp.id, bp.ends_on, bp.amount_due_minor, al.net as allocated
    from public.billing_periods bp
    cross join lateral (
      select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
      from public.payment_allocations pa
      join public.payments p on p.id = pa.payment_id
      where pa.billing_period_id = bp.id and p.status = 'RECORDED'
    ) al
    where bp.workspace_id = p_workspace and bp.voided_at is null and bp.amount_due_minor > 0
  ),
  settled as (
    select
      w.id,
      w.ends_on,
      w.amount_due_minor,
      -- When the last allocation that completed the installment landed.
      (
        select max(p.paid_at at time zone ws.timezone)::date
        from public.payment_allocations pa
        join public.payments p on p.id = pa.payment_id
        join public.workspaces ws on ws.id = p.workspace_id
        where pa.billing_period_id = w.id and pa.kind = 'ALLOCATION' and p.status = 'RECORDED'
      ) as settled_on
    from weeks w
    where w.allocated >= w.amount_due_minor
  ),
  delays as (
    select id, greatest(settled_on - ends_on, 0) as delay_days
    from settled
    where settled_on is not null
  )
  select jsonb_build_object(
    'weeks_total', (select count(*) from weeks),
    'weeks_paid', (select count(*) from settled),
    'weeks_outstanding', (select count(*) from weeks where allocated < amount_due_minor),
    'weeks_on_time', (select count(*) from delays where delay_days <= 7),
    'average_delay_days', (select round(avg(delay_days), 1) from delays),
    'longest_delay_days', (select max(delay_days) from delays),
    'outstanding_minor', coalesce((select sum(amount_due_minor - allocated) from weeks where allocated < amount_due_minor), 0),
    'oldest_outstanding_on', (select min(ends_on) from weeks where allocated < amount_due_minor)
  ) into v_result;

  return v_result;
end;
$$;

-- ── Cierre de mes: una cuota cancelada entera no está «sin publicar» ─────
create or replace function public.month_close_checklist(p_workspace uuid, p_month date) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_tz text;
  v_month date := date_trunc('month', p_month::timestamp)::date;
  v_next date := (v_month + interval '1 month')::date;
  v_current date;
  v_items jsonb := '[]'::jsonb;
  v_count integer;
  v_amount bigint;
begin
  perform app.require_owner(p_workspace);
  select timezone, date_trunc('month', (now() at time zone timezone)::date::timestamp)::date
    into v_tz, v_current
  from public.workspaces where id = p_workspace;

  if v_month >= v_current then
    v_items := v_items || jsonb_build_object(
      'code', 'month_not_finished', 'severity', 'blocker',
      'message', 'El mes todavía no ha terminado.');
  end if;

  if exists (select 1 from public.monthly_closures where workspace_id = p_workspace and month = v_month and status = 'CLOSED') then
    v_items := v_items || jsonb_build_object(
      'code', 'already_closed', 'severity', 'blocker', 'message', 'El mes ya está cerrado.');
  end if;

  select count(*), coalesce(sum(greatest(bp.amount_due_minor - app.period_allocated(bp.id), 0)), 0)
    into v_count, v_amount
  from public.billing_periods bp
  where bp.workspace_id = p_workspace and bp.month_key = v_month and bp.voided_at is null
    and app.period_allocated(bp.id) < bp.amount_due_minor;
  if v_count > 0 then
    v_items := v_items || jsonb_build_object(
      'code', 'weeks_outstanding', 'severity', 'warning', 'count', v_count, 'amount_minor', v_amount,
      'message', format('%s cuota(s) del mes con dinero pendiente.', v_count));
  end if;

  select count(*)
    into v_count
  from public.billing_periods bp
  left join public.weekly_reports wr on wr.billing_period_id = bp.id
  where bp.workspace_id = p_workspace and bp.month_key = v_month and bp.voided_at is null
    and bp.amount_due_minor > 0
    and wr.published_version_id is null;
  if v_count > 0 then
    v_items := v_items || jsonb_build_object(
      'code', 'weeks_unpublished', 'severity', 'warning', 'count', v_count,
      'message', format('%s cuota(s) del mes sin publicar.', v_count));
  end if;

  select count(*), coalesce(sum(app.payment_available(p.id)), 0)
    into v_count, v_amount
  from public.payments p
  where p.workspace_id = p_workspace and p.status = 'RECORDED' and p.kind = 'PAYMENT'
    and (p.paid_at at time zone v_tz)::date >= v_month and (p.paid_at at time zone v_tz)::date < v_next
    and app.payment_available(p.id) > 0;
  if v_count > 0 then
    v_items := v_items || jsonb_build_object(
      'code', 'payments_unallocated', 'severity', 'warning', 'count', v_count, 'amount_minor', v_amount,
      'message', format('%s pago(s) del mes con dinero sin asignar.', v_count));
  end if;

  select count(*)
    into v_count
  from public.payment_confirmation_requests r
  join public.payments p on p.id = r.payment_id
  where r.workspace_id = p_workspace and r.revoked_at is null and r.expires_at >= now()
    and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id)
    and (p.paid_at at time zone v_tz)::date >= v_month and (p.paid_at at time zone v_tz)::date < v_next;
  if v_count > 0 then
    v_items := v_items || jsonb_build_object(
      'code', 'confirmations_pending', 'severity', 'warning', 'count', v_count,
      'message', format('%s confirmación(es) de pago sin respuesta.', v_count));
  end if;

  select count(*)
    into v_count
  from public.day_cancellations c
  where c.workspace_id = p_workspace
    and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) = 'PENDING'
    and c.starts_on < v_next and c.ends_on >= v_month;
  if v_count > 0 then
    v_items := v_items || jsonb_build_object(
      'code', 'day_cancellations_pending', 'severity', 'warning', 'count', v_count,
      'message', format('%s ticket(s) de días cancelados sin firmar.', v_count));
  end if;

  return jsonb_build_object(
    'month', v_month,
    'can_close', not exists (select 1 from jsonb_array_elements(v_items) i where i ->> 'severity' = 'blocker'),
    'items', v_items
  );
end;
$$;

-- ── El recibo de un pago anota los días cancelados de sus cuotas ─────────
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
               'amount_minor', x.applied,
               -- Días cancelados y firmados de esa cuota (0059): cuáles y
               -- cuánto, nunca el motivo, que es cosa de los dos.
               'cancelled_minor', x.cancelled_minor,
               'cancelled_days', (
                 select coalesce(jsonb_agg(jsonb_build_object('from', l.days_from, 'to', l.days_to, 'amount_minor', l.amount_minor)
                                           order by l.days_from), '[]'::jsonb)
                 from public.day_cancellation_lines l
                 join public.day_cancellations dc on dc.id = l.cancellation_id
                 where l.billing_period_id = x.id and dc.confirmed_at is not null and dc.annulled_at is null
               )
             ) order by x.starts_on)
      from (
        select bp.id, bp.starts_on, bp.ends_on, bp.cancelled_minor,
               sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor::bigint else -pa.amount_minor::bigint end) as applied
        from public.payment_allocations pa
        join public.billing_periods bp on bp.id = pa.billing_period_id
        where pa.payment_id = p.id
        group by bp.id, bp.starts_on, bp.ends_on, bp.cancelled_minor
        having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor::bigint else -pa.amount_minor::bigint end) <> 0
      ) x), '[]'::jsonb)
  )
  from public.payments p
  join public.workspaces w on w.id = p.workspace_id
  left join public.payment_methods pm on pm.id = p.payment_method_id
  left join public.payment_confirmations c on c.payment_id = p.id
  where p.id = p_payment;
$$;

-- ── Avisos: pausas, días cancelados pendientes, simetría, histórico ──────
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

    -- Ended and not fully paid, published or not (0059: the CLIENT is told
    -- about the same installments, so the OWNER is too). Not while paused
    -- (BR-23), and not while cancelled days wait for the CLIENT's signature.
    for v_row in
      select bp.id, bp.starts_on, bp.ends_on, bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
      from public.billing_periods bp
      join public.agreements a on a.id = bp.agreement_id
      where bp.workspace_id = v_owner.workspace_id
        and bp.voided_at is null
        and a.status = 'ACTIVE'
        and bp.ends_on < v_today
        and bp.amount_due_minor > app.period_allocated(bp.id)
        and not app.week_is_paused(bp.agreement_id, bp.starts_on, bp.ends_on)
        and not app.period_has_pending_cancellation(bp.id)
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
      v_today := (now() at time zone v_client.timezone)::date;

      for v_row in
        select bp.id, bp.starts_on, bp.ends_on,
               bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
        from public.billing_periods bp
        where bp.workspace_id = v_client.workspace_id
          and bp.agreement_id = v_client.agreement_id
          and bp.voided_at is null
          and bp.ends_on < v_today
          and v_today - greatest(bp.ends_on, coalesce(app.period_cancellation_released_on(bp.id, v_client.timezone), bp.ends_on)) <= 7
          and bp.amount_due_minor > app.period_allocated(bp.id)
          and not app.week_is_paused(bp.agreement_id, bp.starts_on, bp.ends_on)
          and not app.period_has_pending_cancellation(bp.id)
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

-- ── Seguridad ────────────────────────────────────────────────────────────
alter table public.day_cancellations enable row level security;
alter table public.day_cancellation_lines enable row level security;

drop policy if exists day_cancellations_read on public.day_cancellations;
create policy day_cancellations_read on public.day_cancellations for select to authenticated
  using ((workspace_id = any (app.owner_workspaces()) or (client_user_id = ( select auth.uid() as uid) and workspace_id = any (app.member_workspaces()))));

drop policy if exists day_cancellation_lines_read on public.day_cancellation_lines;
create policy day_cancellation_lines_read on public.day_cancellation_lines for select to authenticated
  using ((workspace_id = any (app.owner_workspaces()) or exists (
    select 1 from public.day_cancellations c
    where c.id = cancellation_id and c.client_user_id = ( select auth.uid() as uid) and c.workspace_id = any (app.member_workspaces()))));

-- Written only by the functions above, which are security definer.
revoke all on public.day_cancellations from public, anon, authenticated;
revoke all on public.day_cancellation_lines from public, anon, authenticated;
grant select on public.day_cancellations to authenticated;
grant select on public.day_cancellation_lines to authenticated;
grant all on public.day_cancellations to service_role;
grant all on public.day_cancellation_lines to service_role;

revoke all on function app.guard_day_cancellation() from public, anon, authenticated;
revoke all on function app.guard_day_cancellation_lines() from public, anon, authenticated;
revoke all on function app.day_cancellation_plan(uuid, date, date, uuid) from public, anon, authenticated;
revoke all on function app.period_has_pending_cancellation(uuid) from public, anon, authenticated;
revoke all on function app.period_cancellation_released_on(uuid, text) from public, anon, authenticated;
revoke all on function app.day_cancellation_status(timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone) from public, anon;
revoke all on function app.describe_days(date, date) from public, anon, authenticated;
revoke all on function app.euros(bigint) from public, anon, authenticated;
revoke all on function public.day_cancellation_preview(uuid, date, date) from public, anon;
revoke all on function public.request_day_cancellation(uuid, date, date, text, jsonb, integer) from public, anon;
revoke all on function public.confirm_day_cancellation(uuid, uuid) from public, anon;
revoke all on function public.withdraw_day_cancellation(uuid, text) from public, anon;
revoke all on function public.annul_day_cancellation(uuid, text) from public, anon;

grant execute on function app.guard_day_cancellation() to service_role;
grant execute on function app.guard_day_cancellation_lines() to service_role;
grant execute on function app.day_cancellation_plan(uuid, date, date, uuid) to service_role;
grant execute on function app.period_has_pending_cancellation(uuid) to service_role;
grant execute on function app.period_cancellation_released_on(uuid, text) to service_role;
grant execute on function app.describe_days(date, date) to service_role;
grant execute on function app.euros(bigint) to service_role;
grant execute on function app.day_cancellation_status(timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone) to authenticated, service_role;
grant execute on function public.day_cancellation_preview(uuid, date, date) to authenticated, service_role;
grant execute on function public.request_day_cancellation(uuid, date, date, text, jsonb, integer) to authenticated, service_role;
grant execute on function public.confirm_day_cancellation(uuid, uuid) to authenticated, service_role;
grant execute on function public.withdraw_day_cancellation(uuid, text) to authenticated, service_role;
grant execute on function public.annul_day_cancellation(uuid, text) to authenticated, service_role;

-- ── El resumen del cambio de tarifa, en español ─────────────────────────
-- `to_char(…, 'TMmonth')` sigue lc_time, que en producción es en_US:
-- «Nueva tarifa mensual desde november 2026».
create or replace function public.set_agreement_rate(p_agreement uuid, p_amount_minor bigint, p_effective_from date, p_today date default NULL::date) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
  v_current public.agreement_rates;
  v_next_start date;
  v_new uuid;
  v_today date;
  v_repriced integer;
begin
  select workspace_id into v_workspace from public.agreements where id = p_agreement;
  if v_workspace is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_workspace);

  if p_amount_minor <= 0 then
    raise exception 'invalid_amount|El importe debe ser mayor que cero.' using errcode = 'AP003';
  end if;

  if p_effective_from < (select a.starts_on from public.agreements a where a.id = p_agreement) then
    raise exception 'rate_conflict|La tarifa no puede empezar antes que el acuerdo.' using errcode = 'AP004';
  end if;

  -- A monthly rate starts with a month (0054), and only a month that has not
  -- begun: nothing that is running or past is ever re-priced.
  if extract(day from p_effective_from) <> 1 then
    raise exception 'rate_not_on_month|La tarifa tiene que empezar el día 1 de un mes.' using errcode = 'AP003';
  end if;
  -- `p_today` exists for tests that simulate a date, like ensure_billing_periods.
  select coalesce(p_today, (now() at time zone w.timezone)::date) into v_today
  from public.agreements a join public.workspaces w on w.id = a.workspace_id where a.id = p_agreement;
  if p_effective_from <= v_today then
    raise exception 'rate_retroactive|La tarifa solo puede cambiar desde un mes que aún no ha empezado.' using errcode = 'AP004';
  end if;

  v_current := app.rate_on(p_agreement, p_effective_from);

  if v_current.id is not null then
    if v_current.effective_from >= p_effective_from then
      raise exception 'rate_conflict|Ya existe una tarifa desde esa fecha.' using errcode = 'AP004';
    end if;
    update public.agreement_rates
    set effective_until = p_effective_from
    where id = v_current.id;
  end if;

  -- A rate already scheduled after this date bounds the new one.
  select min(r.effective_from) into v_next_start
  from public.agreement_rates r
  where r.agreement_id = p_agreement and r.effective_from > p_effective_from;

  insert into public.agreement_rates (
    workspace_id, agreement_id, amount_minor, effective_from, effective_until, created_by
  )
  values (v_workspace, p_agreement, p_amount_minor, p_effective_from, v_next_start, auth.uid())
  returning id into v_new;

  -- An installment materialised ahead of time in a month not started, holding
  -- no money, takes the new split; anything with an allocation keeps its own.
  update public.billing_periods bp
     set amount_due_minor = app.installment_amount(p_amount_minor, app.installment_index(bp.starts_on)), rate_id = v_new
   where bp.agreement_id = p_agreement
     and bp.voided_at is null
     and bp.month_key >= p_effective_from
     and (v_next_start is null or bp.month_key < v_next_start)
     and bp.month_key > v_today
     and not exists (select 1 from public.payment_allocations pa where pa.billing_period_id = bp.id);
  get diagnostics v_repriced = row_count;

  perform app.log_audit(
    v_workspace, 'rate.changed', 'agreement', p_agreement,
    -- Spanish whatever the server's lc_time (production runs en_US).
    format('Nueva tarifa mensual desde %s', app.month_label(p_effective_from)),
    jsonb_build_object('amount_minor', p_amount_minor, 'effective_from', p_effective_from,
                       'effective_until', v_next_start, 'previous_amount_minor', v_current.amount_minor,
                       'repriced_periods', v_repriced)
  );

  return v_new;
end;
$$;

-- ── Versión ──────────────────────────────────────────────────────────────
create or replace function app.schema_version() returns text
    language sql immutable
    set search_path to ''
    as $$
  select 'v1.6-2026-09-24';
$$;
