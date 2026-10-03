-- 0060 · «Ya te he pagado», recordatorio antes de vencer y fin del acuerdo
--
-- «Ya te he pagado». El CLIENTE avisa de que ha pagado: importe, día, método,
-- una nota y, si quiere, una captura. No es un pago: no mueve dinero, no se
-- asigna a ninguna cuota y no cambia ninguna deuda. El OWNER lo convierte en
-- un pago de verdad con un toque (el formulario de pago viene relleno) o lo
-- descarta con un motivo que el CLIENTE ve. Quien apunta el dinero sigue
-- siendo el OWNER (BR-57).
--
-- Recordatorio. El último día de una cuota que aún debe dinero, el CLIENTE
-- recibe «mañana vence», una vez por cuota. Ni en pausa, ni con días
-- cancelados esperando firma, ni si la cuota ya está pagada.
--
-- Fin del acuerdo. El OWNER elige el último día (el final de una cuota), ve la
-- liquidación (lo que queda por cobrar hasta ese día y el crédito que habría
-- que devolver) y confirma: las cuotas posteriores sin dinero se anulan, no se
-- generan más y el CLIENTE recibe un aviso. Se puede reabrir: las cuotas que
-- anuló el fin vuelven, y el resto se genera como siempre.

set check_function_bodies = off;

alter type public.notification_type add value if not exists 'INSTALLMENT_DUE_SOON';
alter type public.notification_type add value if not exists 'PAYMENT_NOTICE_SUBMITTED';
alter type public.notification_type add value if not exists 'PAYMENT_NOTICE_DISMISSED';
alter type public.notification_type add value if not exists 'AGREEMENT_ENDED';
alter type public.notification_type add value if not exists 'AGREEMENT_REOPENED';

-- ── Fin del acuerdo: cuándo y por qué ────────────────────────────────────
alter table public.agreements add column if not exists ended_at timestamp with time zone;
alter table public.agreements add column if not exists end_reason text;
alter table public.agreements drop constraint if exists agreements_end_reason_check;
alter table public.agreements
  add constraint agreements_end_reason_check check (((end_reason is null) or (length(end_reason) <= 500)));

-- ── Avisos de pago del CLIENTE ───────────────────────────────────────────
create table if not exists public.payment_notices (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    agreement_id uuid not null,
    client_user_id uuid not null,
    amount_minor public.money_minor not null,
    paid_on date not null,
    payment_method_id uuid,
    note text,
    proof_storage_path text,
    proof_mime_type text,
    proof_size_bytes bigint,
    proof_sha256 bytea,
    created_at timestamp with time zone default now() not null,
    resolved_payment_id uuid,
    resolved_at timestamp with time zone,
    resolved_by uuid,
    dismissed_at timestamp with time zone,
    dismissed_by uuid,
    dismiss_reason text,
    constraint payment_notices_pkey primary key (id),
    constraint payment_notices_amount_minor_check check (((amount_minor)::bigint > 0)),
    constraint payment_notices_note_check check (((note is null) or (length(note) <= 280))),
    constraint payment_notices_dismiss_reason_check check (((dismiss_reason is null) or ((length(btrim(dismiss_reason)) >= 1) and (length(dismiss_reason) <= 280)))),
    constraint payment_notices_proof_consistency check ((((proof_storage_path is null) = (proof_mime_type is null)) and ((proof_storage_path is null) = (proof_size_bytes is null)))),
    constraint payment_notices_resolved_consistency check ((((resolved_at is null) = (resolved_payment_id is null)) and ((resolved_at is null) = (resolved_by is null)))),
    constraint payment_notices_dismissed_consistency check ((((dismissed_at is null) = (dismissed_by is null)) and ((dismissed_at is null) = (dismiss_reason is null)))),
    constraint payment_notices_one_outcome check ((not ((resolved_at is not null) and (dismissed_at is not null)))),
    constraint payment_notices_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict,
    constraint payment_notices_agreement_id_fkey foreign key (agreement_id) references public.agreements(id) on delete restrict,
    constraint payment_notices_client_user_id_fkey foreign key (client_user_id) references public.profiles(id) on delete restrict,
    constraint payment_notices_payment_method_id_fkey foreign key (payment_method_id) references public.payment_methods(id) on delete restrict,
    constraint payment_notices_resolved_payment_id_fkey foreign key (resolved_payment_id) references public.payments(id) on delete restrict,
    constraint payment_notices_resolved_by_fkey foreign key (resolved_by) references public.profiles(id) on delete restrict,
    constraint payment_notices_dismissed_by_fkey foreign key (dismissed_by) references public.profiles(id) on delete restrict
);

comment on table public.payment_notices is 'The CLIENT says they have paid (0060). A notice, never a payment: the OWNER records the payment or dismisses the notice.';

create index if not exists payment_notices_agreement on public.payment_notices using btree (agreement_id, created_at desc);
create index if not exists payment_notices_workspace_id_fk on public.payment_notices using btree (workspace_id);
create index if not exists payment_notices_client_user_id_fk on public.payment_notices using btree (client_user_id);
create index if not exists payment_notices_payment_method_id_fk on public.payment_notices using btree (payment_method_id);
create index if not exists payment_notices_resolved_payment_id_fk on public.payment_notices using btree (resolved_payment_id);
create index if not exists payment_notices_resolved_by_fk on public.payment_notices using btree (resolved_by);
create index if not exists payment_notices_dismissed_by_fk on public.payment_notices using btree (dismissed_by);

create or replace function app.guard_payment_notice() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'notice_immutable|Un aviso de pago no se borra.' using errcode = 'AP007';
  end if;
  if new.workspace_id is distinct from old.workspace_id
     or new.agreement_id is distinct from old.agreement_id
     or new.client_user_id is distinct from old.client_user_id
     or new.amount_minor is distinct from old.amount_minor
     or new.paid_on is distinct from old.paid_on
     or new.payment_method_id is distinct from old.payment_method_id
     or new.note is distinct from old.note
     or new.proof_storage_path is distinct from old.proof_storage_path
     or new.created_at is distinct from old.created_at
     or (old.resolved_at is not null and (new.resolved_at, new.resolved_payment_id, new.resolved_by) is distinct from (old.resolved_at, old.resolved_payment_id, old.resolved_by))
     or (old.dismissed_at is not null and (new.dismissed_at, new.dismissed_by, new.dismiss_reason) is distinct from (old.dismissed_at, old.dismissed_by, old.dismiss_reason))
  then
    raise exception 'notice_immutable|Un aviso de pago no se reescribe.' using errcode = 'AP007';
  end if;
  return new;
end;
$$;

drop trigger if exists payment_notices_guard on public.payment_notices;
create trigger payment_notices_guard before delete or update on public.payment_notices for each row execute function app.guard_payment_notice();
drop trigger if exists payment_notices_operational_mode on public.payment_notices;
create trigger payment_notices_operational_mode before insert or delete or update on public.payment_notices for each statement execute function app.guard_operational_mode();

-- Which methods the CLIENT can say they paid with: names only, active only.
create or replace function public.client_payment_methods() returns table(id uuid, name text)
    language sql stable security definer
    set search_path to ''
    as $$
  select pm.id, pm.name
  from public.payment_methods pm
  where pm.active and pm.archived_at is null
    and app.is_member(pm.workspace_id)
  order by pm.sort_order, pm.name;
$$;

create or replace function public.submit_payment_notice(p_amount_minor bigint, p_paid_on date, p_payment_method_id uuid default null, p_note text default null, p_proof_upload uuid default null) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_today date;
  v_proof public.storage_uploads;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_id uuid;
begin
  select a.* into v_agreement
  from public.agreements a
  where a.client_user_id = auth.uid() and a.status in ('ACTIVE', 'PAUSED') and app.is_client(a.workspace_id)
  order by a.starts_on desc
  limit 1;
  if v_agreement.id is null then
    raise exception 'no_agreement|No tienes ningún acuerdo en curso.' using errcode = 'AP001';
  end if;

  select (now() at time zone w.timezone)::date into v_today from public.workspaces w where w.id = v_agreement.workspace_id;
  if p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'invalid_amount|El importe tiene que ser mayor que cero.' using errcode = 'AP003';
  end if;
  if p_amount_minor > 10000000 then
    raise exception 'invalid_amount|Ese importe no parece correcto.' using errcode = 'AP003';
  end if;
  if p_paid_on is null or p_paid_on > v_today or p_paid_on < v_today - 120 then
    raise exception 'invalid_date|La fecha tiene que ser de hoy o de los últimos cuatro meses.' using errcode = 'AP003';
  end if;
  if v_note is not null and length(v_note) > 280 then
    raise exception 'note_too_long|La nota no puede pasar de 280 caracteres.' using errcode = 'AP003';
  end if;
  if p_payment_method_id is not null and not exists (
    select 1 from public.payment_methods pm where pm.id = p_payment_method_id and pm.workspace_id = v_agreement.workspace_id
  ) then
    raise exception 'method_not_found|Ese método de pago no existe.' using errcode = 'AP002';
  end if;
  -- One open notice at a time for the same money: a double tap is not two payments.
  if exists (
    select 1 from public.payment_notices n
    where n.agreement_id = v_agreement.id and n.resolved_at is null and n.dismissed_at is null
      and n.amount_minor = p_amount_minor and n.paid_on = p_paid_on
  ) then
    raise exception 'notice_duplicate|Ya has avisado de este pago; está esperando a que se registre.' using errcode = 'AP004';
  end if;

  if p_proof_upload is not null then
    v_proof := app.consume_upload_ticket(p_proof_upload, 'PAYMENT_PROOF', v_agreement.workspace_id, 'submit_payment_notice');
  end if;

  insert into public.payment_notices (
    workspace_id, agreement_id, client_user_id, amount_minor, paid_on, payment_method_id, note,
    proof_storage_path, proof_mime_type, proof_size_bytes, proof_sha256
  )
  values (
    v_agreement.workspace_id, v_agreement.id, auth.uid(), p_amount_minor, p_paid_on, p_payment_method_id, v_note,
    v_proof.storage_path, v_proof.mime_type, v_proof.size_bytes, v_proof.sha256
  )
  returning id into v_id;

  perform app.log_audit(
    v_agreement.workspace_id, 'payment_notice.submitted', 'payment_notice', v_id,
    format('El cliente avisa de un pago de %s €', app.euros(p_amount_minor)),
    jsonb_build_object('amount_minor', p_amount_minor, 'paid_on', p_paid_on, 'has_proof', v_proof.id is not null)
  );

  insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
  select v_agreement.workspace_id, m.user_id, 'PAYMENT_NOTICE_SUBMITTED', auth.uid(), 'payment_notice', v_id,
         jsonb_build_object('amount_minor', p_amount_minor, 'paid_on', p_paid_on),
         '/pagos/nuevo?aviso=' || v_id::text
  from public.memberships m
  where m.workspace_id = v_agreement.workspace_id and m.role = 'OWNER' and m.status = 'ACTIVE';

  return jsonb_build_object('notice_id', v_id);
end;
$$;

create or replace function public.resolve_payment_notice(p_notice uuid, p_payment uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_notice public.payment_notices;
begin
  select * into v_notice from public.payment_notices where id = p_notice for update;
  if v_notice.id is null then
    raise exception 'notice_not_found|No hemos encontrado ese aviso.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_notice.workspace_id);
  if v_notice.resolved_at is not null or v_notice.dismissed_at is not null then
    raise exception 'notice_closed|Ese aviso ya está cerrado.' using errcode = 'AP004';
  end if;
  if not exists (
    select 1 from public.payments p
    where p.id = p_payment and p.agreement_id = v_notice.agreement_id and p.kind = 'PAYMENT' and p.status = 'RECORDED'
  ) then
    raise exception 'payment_not_found|Ese pago no es de este acuerdo.' using errcode = 'AP002';
  end if;

  update public.payment_notices
     set resolved_payment_id = p_payment, resolved_at = now(), resolved_by = auth.uid()
   where id = p_notice;

  perform app.log_audit(
    v_notice.workspace_id, 'payment_notice.resolved', 'payment_notice', p_notice,
    format('Aviso de pago registrado como pago (%s €)', app.euros(v_notice.amount_minor)),
    jsonb_build_object('payment_id', p_payment)
  );
  return jsonb_build_object('notice_id', p_notice, 'payment_id', p_payment);
end;
$$;

create or replace function public.dismiss_payment_notice(p_notice uuid, p_reason text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_notice public.payment_notices;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select * into v_notice from public.payment_notices where id = p_notice for update;
  if v_notice.id is null then
    raise exception 'notice_not_found|No hemos encontrado ese aviso.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_notice.workspace_id);
  if v_notice.resolved_at is not null or v_notice.dismissed_at is not null then
    raise exception 'notice_closed|Ese aviso ya está cerrado.' using errcode = 'AP004';
  end if;
  if length(v_reason) < 1 or length(v_reason) > 280 then
    raise exception 'reason_required|Escribe el motivo (lo verá el cliente).' using errcode = 'AP003';
  end if;

  update public.payment_notices
     set dismissed_at = now(), dismissed_by = auth.uid(), dismiss_reason = v_reason
   where id = p_notice;

  perform app.log_audit(
    v_notice.workspace_id, 'payment_notice.dismissed', 'payment_notice', p_notice,
    format('Aviso de pago descartado (%s €)', app.euros(v_notice.amount_minor)),
    jsonb_build_object('reason', v_reason)
  );

  insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
  values (v_notice.workspace_id, v_notice.client_user_id, 'PAYMENT_NOTICE_DISMISSED', auth.uid(), 'payment_notice', p_notice,
          jsonb_build_object('amount_minor', v_notice.amount_minor, 'reason', v_reason),
          '/cliente/pagos/avisar');
  return jsonb_build_object('notice_id', p_notice, 'status', 'DISMISSED');
end;
$$;

-- ── Fin del acuerdo ──────────────────────────────────────────────────────
-- What ending on `p_ends_on` would mean, without doing it.
create or replace function public.agreement_settlement(p_agreement uuid, p_ends_on date) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_blocked jsonb;
  v_void jsonb;
  v_owed bigint;
  v_credit bigint;
begin
  select * into v_agreement from public.agreements where id = p_agreement;
  if v_agreement.id is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_agreement.workspace_id);

  if p_ends_on is null or p_ends_on < v_agreement.starts_on then
    raise exception 'invalid_end|El último día no puede ser anterior al inicio del acuerdo.' using errcode = 'AP003';
  end if;
  if (select b.ends_on from app.installment_of(p_ends_on) b) <> p_ends_on then
    raise exception 'end_not_on_grid|El acuerdo tiene que terminar el último día de una cuota (7, 14, 21 o fin de mes).' using errcode = 'AP003';
  end if;

  -- After the last day: installments that go away, and the ones that cannot because they hold money.
  select coalesce(jsonb_agg(jsonb_build_object('id', bp.id, 'starts_on', bp.starts_on, 'ends_on', bp.ends_on, 'amount_due_minor', bp.amount_due_minor) order by bp.starts_on), '[]'::jsonb)
    into v_void
  from public.billing_periods bp
  where bp.agreement_id = p_agreement and bp.voided_at is null and bp.starts_on > p_ends_on
    and app.period_allocated(bp.id) = 0;

  select coalesce(jsonb_agg(jsonb_build_object('id', bp.id, 'starts_on', bp.starts_on, 'ends_on', bp.ends_on, 'allocated_minor', app.period_allocated(bp.id)) order by bp.starts_on), '[]'::jsonb)
    into v_blocked
  from public.billing_periods bp
  where bp.agreement_id = p_agreement and bp.voided_at is null and bp.starts_on > p_ends_on
    and app.period_allocated(bp.id) <> 0;

  -- Up to the last day: what is still owed, ended or not.
  select coalesce(sum(greatest(bp.amount_due_minor - app.period_allocated(bp.id), 0)), 0) into v_owed
  from public.billing_periods bp
  where bp.agreement_id = p_agreement and bp.voided_at is null and bp.ends_on <= p_ends_on;

  -- Money received and assigned to no installment: what would have to go back.
  select coalesce(sum(app.payment_available(p.id)), 0) into v_credit
  from public.payments p
  where p.agreement_id = p_agreement and p.kind = 'PAYMENT' and p.status = 'RECORDED' and not p.historical;

  return jsonb_build_object(
    'ends_on', p_ends_on,
    'owed_minor', v_owed,
    'credit_minor', v_credit,
    'to_void', v_void,
    'blocked', v_blocked,
    'can_end', jsonb_array_length(v_blocked) = 0
  );
end;
$$;

create or replace function public.end_agreement(p_agreement uuid, p_ends_on date, p_reason text default null) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_settlement jsonb;
  v_voided integer;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_agreement from public.agreements where id = p_agreement for update;
  if v_agreement.id is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_agreement.workspace_id);
  if v_agreement.ended_at is not null then
    raise exception 'already_ended|Este acuerdo ya está finalizado. Reábrelo si quieres cambiar la fecha.' using errcode = 'AP004';
  end if;
  if v_reason is not null and length(v_reason) > 500 then
    raise exception 'reason_too_long|El motivo no puede pasar de 500 caracteres.' using errcode = 'AP003';
  end if;

  v_settlement := public.agreement_settlement(p_agreement, p_ends_on);
  if not (v_settlement ->> 'can_end')::boolean then
    raise exception 'installments_with_money|Hay cuotas después de ese día con dinero asignado. Cambia el reparto de esos pagos antes de finalizar.' using errcode = 'AP004';
  end if;

  update public.billing_periods bp
     set status = 'VOID', voided_at = now(), voided_by = auth.uid(), void_reason = 'Acuerdo finalizado'
   where bp.agreement_id = p_agreement and bp.voided_at is null and bp.starts_on > p_ends_on
     and app.period_allocated(bp.id) = 0;
  get diagnostics v_voided = row_count;

  update public.agreements
     set ends_on = p_ends_on, ended_at = now(), end_reason = v_reason
   where id = p_agreement;

  perform app.log_audit(
    v_agreement.workspace_id, 'agreement.ended', 'agreement', p_agreement,
    format('Acuerdo finalizado el %s', to_char(p_ends_on, 'DD/MM/YYYY')),
    jsonb_build_object('ends_on', p_ends_on, 'reason', v_reason, 'voided', v_voided,
                       'owed_minor', v_settlement -> 'owed_minor', 'credit_minor', v_settlement -> 'credit_minor')
  );

  if v_agreement.client_user_id is not null then
    insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
    values (v_agreement.workspace_id, v_agreement.client_user_id, 'AGREEMENT_ENDED', auth.uid(), 'agreement', p_agreement,
            jsonb_build_object('ends_on', p_ends_on, 'reason', v_reason, 'owed_minor', v_settlement -> 'owed_minor'),
            '/cliente');
  end if;

  return v_settlement || jsonb_build_object('voided', v_voided);
end;
$$;

create or replace function public.reopen_agreement(p_agreement uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_restored integer;
  v_created integer;
begin
  select * into v_agreement from public.agreements where id = p_agreement for update;
  if v_agreement.id is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_agreement.workspace_id);
  if v_agreement.ended_at is null then
    raise exception 'not_ended|Este acuerdo no está finalizado.' using errcode = 'AP004';
  end if;

  -- Only what the end voided comes back; a void the OWNER made by hand stays.
  update public.billing_periods bp
     set voided_at = null, voided_by = null, void_reason = null,
         status = app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), null)
   where bp.agreement_id = p_agreement and bp.void_reason = 'Acuerdo finalizado'
     and bp.voided_at >= v_agreement.ended_at;
  get diagnostics v_restored = row_count;

  update public.agreements set ends_on = null, ended_at = null, end_reason = null where id = p_agreement;

  v_created := public.ensure_billing_periods(v_agreement.workspace_id, null);

  perform app.log_audit(
    v_agreement.workspace_id, 'agreement.reopened', 'agreement', p_agreement,
    'Acuerdo reabierto',
    jsonb_build_object('previous_ends_on', v_agreement.ends_on, 'restored', v_restored, 'created', v_created)
  );

  if v_agreement.client_user_id is not null then
    insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
    values (v_agreement.workspace_id, v_agreement.client_user_id, 'AGREEMENT_REOPENED', auth.uid(), 'agreement', p_agreement,
            jsonb_build_object('previous_ends_on', v_agreement.ends_on), '/cliente');
  end if;

  return jsonb_build_object('restored', v_restored, 'created', v_created);
end;
$$;

-- ── Avisos: el recordatorio del último día ───────────────────────────────
-- `p_today` exists for tests that simulate a date, like ensure_billing_periods;
-- the scheduler calls it without arguments.
drop function if exists public.run_notification_jobs();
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
      v_today := coalesce(p_today, (now() at time zone v_client.timezone)::date);

      -- 0060: el último día de la cuota, «mañana vence», si aún debe algo.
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
alter table public.payment_notices enable row level security;
drop policy if exists payment_notices_read on public.payment_notices;
create policy payment_notices_read on public.payment_notices for select to authenticated
  using ((workspace_id = any (app.owner_workspaces()) or (client_user_id = ( select auth.uid() as uid) and workspace_id = any (app.member_workspaces()))));

revoke all on public.payment_notices from public, anon, authenticated;
grant select on public.payment_notices to authenticated;
grant all on public.payment_notices to service_role;

revoke all on function public.run_notification_jobs(date) from public, anon, authenticated;
grant execute on function public.run_notification_jobs(date) to service_role;
revoke all on function app.guard_payment_notice() from public, anon, authenticated;
revoke all on function public.client_payment_methods() from public, anon;
revoke all on function public.submit_payment_notice(bigint, date, uuid, text, uuid) from public, anon;
revoke all on function public.resolve_payment_notice(uuid, uuid) from public, anon;
revoke all on function public.dismiss_payment_notice(uuid, text) from public, anon;
revoke all on function public.agreement_settlement(uuid, date) from public, anon;
revoke all on function public.end_agreement(uuid, date, text) from public, anon;
revoke all on function public.reopen_agreement(uuid) from public, anon;
grant execute on function app.guard_payment_notice() to service_role;
grant execute on function public.client_payment_methods() to authenticated, service_role;
grant execute on function public.submit_payment_notice(bigint, date, uuid, text, uuid) to authenticated, service_role;
grant execute on function public.resolve_payment_notice(uuid, uuid) to authenticated, service_role;
grant execute on function public.dismiss_payment_notice(uuid, text) to authenticated, service_role;
grant execute on function public.agreement_settlement(uuid, date) to authenticated, service_role;
grant execute on function public.end_agreement(uuid, date, text) to authenticated, service_role;
grant execute on function public.reopen_agreement(uuid) to authenticated, service_role;

-- ── Versión ──────────────────────────────────────────────────────────────
create or replace function app.schema_version() returns text
    language sql immutable
    set search_path to ''
    as $$
  select 'v1.7-2026-09-24';
$$;
