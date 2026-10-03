-- 0062 · Auditoría del 2026-09-26: finalizar el acuerdo sin tickets colgados,
-- avisos de pago a prueba de doble toque y de reintento.
--
-- 1. `end_agreement` anulaba las cuotas posteriores al último día pero dejaba
--    «pendientes» los tickets de días cancelados sin firmar que las tocaban:
--    el CLIENTE veía un ticket que no podía firmar («Las cuotas han cambiado…»)
--    hasta que caducaba a los 14 días. Ahora se retiran al finalizar, con un
--    evento de auditoría cada uno, y `agreement_settlement` los enseña antes
--    (`withdraw`).
-- 2. `resolve_payment_notice` es idempotente para el mismo pago: un
--    «Registrar pago» reintentado (misma clave de idempotencia) ya no falla
--    con «Ese aviso ya está cerrado».
-- 3. Un índice único parcial garantiza un solo aviso abierto por importe y
--    día; `submit_payment_notice` traduce la colisión al mismo mensaje.
--
-- Sin cambios de firma; `create or replace` conserva los permisos. No
-- reescribe ninguna fila existente (en producción no hay avisos ni tickets).

set check_function_bodies = off;

create unique index if not exists payment_notices_open_unique on public.payment_notices using btree (agreement_id, amount_minor, paid_on) where ((resolved_at is null) and (dismissed_at is null));

create or replace function public.agreement_settlement(p_agreement uuid, p_ends_on date) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_blocked jsonb;
  v_void jsonb;
  v_withdraw jsonb;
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

  -- Unsigned «días cancelados» tickets that touch an installment after the
  -- last day: that installment goes away, so the ticket could never be
  -- signed (0062). Ending withdraws them instead of leaving them pending.
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'starts_on', c.starts_on, 'ends_on', c.ends_on) order by c.starts_on), '[]'::jsonb)
    into v_withdraw
  from public.day_cancellations c
  where c.agreement_id = p_agreement
    and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) = 'PENDING'
    and exists (
      select 1 from public.day_cancellation_lines l
      join public.billing_periods bp on bp.id = l.billing_period_id
      where l.cancellation_id = c.id and bp.voided_at is null and bp.starts_on > p_ends_on
    );

  -- Money received and assigned to no installment: what would have to go back.
  select coalesce(sum(app.payment_available(p.id)), 0) into v_credit
  from public.payments p
  where p.agreement_id = p_agreement and p.kind = 'PAYMENT' and p.status = 'RECORDED' and not p.historical;

  return jsonb_build_object(
    'ends_on', p_ends_on,
    'owed_minor', v_owed,
    'credit_minor', v_credit,
    'to_void', v_void,
    'withdraw', v_withdraw,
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
  v_withdrawn integer := 0;
  v_ticket record;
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

  -- An unsigned ticket on an installment that is about to go away could never
  -- be signed; left alone it stays «pendiente» for the CLIENT until it
  -- expires. It is withdrawn, as the OWNER would by hand (0062).
  for v_ticket in
    select c.id, c.starts_on, c.ends_on
    from public.day_cancellations c
    where c.id in (select (x ->> 'id')::uuid from jsonb_array_elements(v_settlement -> 'withdraw') x)
    for update
  loop
    update public.day_cancellations
       set withdrawn_at = now(), withdrawn_by = auth.uid(), withdraw_reason = 'Acuerdo finalizado'
     where id = v_ticket.id and withdrawn_at is null and confirmed_at is null and annulled_at is null;
    if found then
      v_withdrawn := v_withdrawn + 1;
      perform app.log_audit(
        v_agreement.workspace_id, 'day_cancellation.withdrawn', 'day_cancellation', v_ticket.id,
        format('Ticket de días cancelados retirado al finalizar el acuerdo: %s', app.describe_days(v_ticket.starts_on, v_ticket.ends_on)),
        jsonb_build_object('reason', 'Acuerdo finalizado', 'was', 'PENDING')
      );
    end if;
  end loop;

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
    jsonb_build_object('ends_on', p_ends_on, 'reason', v_reason, 'voided', v_voided, 'withdrawn_cancellations', v_withdrawn,
                       'owed_minor', v_settlement -> 'owed_minor', 'credit_minor', v_settlement -> 'credit_minor')
  );

  if v_agreement.client_user_id is not null then
    insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
    values (v_agreement.workspace_id, v_agreement.client_user_id, 'AGREEMENT_ENDED', auth.uid(), 'agreement', p_agreement,
            jsonb_build_object('ends_on', p_ends_on, 'reason', v_reason, 'owed_minor', v_settlement -> 'owed_minor'),
            '/cliente');
  end if;

  return v_settlement || jsonb_build_object('voided', v_voided, 'withdrawn_cancellations', v_withdrawn);
end;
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

  begin
    insert into public.payment_notices (
      workspace_id, agreement_id, client_user_id, amount_minor, paid_on, payment_method_id, note,
      proof_storage_path, proof_mime_type, proof_size_bytes, proof_sha256
    )
    values (
      v_agreement.workspace_id, v_agreement.id, auth.uid(), p_amount_minor, p_paid_on, p_payment_method_id, v_note,
      v_proof.storage_path, v_proof.mime_type, v_proof.size_bytes, v_proof.sha256
    )
    returning id into v_id;
  exception when unique_violation then
    -- Two taps at once: the check above let both through, the index did not.
    raise exception 'notice_duplicate|Ya has avisado de este pago; está esperando a que se registre.' using errcode = 'AP004';
  end;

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
  -- The same answer twice is one answer: a retried «Registrar pago» returns
  -- the payment it already recorded (idempotency key) and lands here again.
  if v_notice.resolved_payment_id is not distinct from p_payment and v_notice.resolved_at is not null then
    return jsonb_build_object('notice_id', p_notice, 'payment_id', p_payment);
  end if;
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

create or replace function app.schema_version() returns text
    language sql immutable
    set search_path to ''
    as $$
  select 'v1.9-2026-09-26';
$$;
