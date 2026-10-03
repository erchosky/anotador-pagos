-- 05_payments
-- Payments and their allocation to installments. `record_payment` writes the
-- payment, its allocations and the ledger income in one transaction;
-- refunds, voids and reallocations are reversals, never edits. Installments a
-- payment touches are locked in one deterministic order first. The CLIENT's
-- voluntary extra (`extra_minor`, 0054) rides on the payment and never on the
-- debt: it is not allocated and has its own ledger mirror.

set check_function_bodies = off;

create function app.check_payment_allocation_limits() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_payment_id uuid := coalesce(new.payment_id, old.payment_id);
  v_payment public.payments;
  v_net bigint;
begin
  select * into v_payment from public.payments where id = v_payment_id;
  if v_payment.id is null then
    return null;
  end if;

  v_net := app.payment_allocated(v_payment_id);

  if v_net < 0 then
    raise exception 'reversal_exceeds_allocation|La reversión supera lo asignado.'
      using errcode = 'AP007';
  end if;

  -- A historical payment covers weeks only through `settle_history`, which
  -- marks the transaction; every other path is still refused.
  if v_payment.historical and v_net <> 0
     and current_setting('app.settling_history', true) is distinct from 'on'
  then
    raise exception 'historical_payment_allocation|Un pago histórico documenta dinero recibido antes de la primera cuota; no se asigna a cuotas.'
      using errcode = 'AP004';
  end if;

  if v_net + app.payment_refunded(v_payment_id) > v_payment.amount_minor then
    raise exception 'allocation_exceeds_payment|La asignación supera el dinero disponible del pago (importe menos reembolsos).'
      using errcode = 'AP007';
  end if;

  return null;
end;
$$;



create function app.check_refund_limits() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_parent public.payments;
begin
  if new.kind <> 'REFUND' or new.parent_payment_id is null then
    return null;
  end if;

  select * into v_parent from public.payments where id = new.parent_payment_id;

  if app.payment_refunded(new.parent_payment_id) > coalesce(v_parent.amount_minor, 0) then
    raise exception 'refund_exceeds_payment|El reembolso supera el importe del pago original.'
      using errcode = 'AP007';
  end if;

  if app.payment_refunded(new.parent_payment_id) + app.payment_allocated(new.parent_payment_id)
     > coalesce(v_parent.amount_minor, 0) then
    raise exception 'refund_exceeds_available|Reembolso y asignaciones superan el importe del pago.'
      using errcode = 'AP007';
  end if;

  if app.payment_extra_refunded(new.parent_payment_id) > coalesce(v_parent.extra_minor, 0) then
    raise exception 'refund_exceeds_extra|El reembolso del extra supera el extra recibido.'
      using errcode = 'AP007';
  end if;

  return null;
end;
$$;



create function app.historical_description(p_date_precision text, p_month_total boolean) returns text
    language sql immutable
    set search_path to ''
    as $$
  select case
    when p_month_total then 'Cobro del acuerdo (histórico · total del mes, día no consta)'
    when p_date_precision = 'MONTH' then 'Cobro del acuerdo (histórico · día no consta)'
    else 'Cobro del acuerdo (histórico)'
  end;
$$;



create function app.lock_payment_periods(p_payment uuid, p_plan jsonb) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  perform 1
    from public.billing_periods bp
   where bp.id in (
           select pa.billing_period_id from public.payment_allocations pa where p_payment is not null and pa.payment_id = p_payment
           union
           select (item ->> 'billing_period_id')::uuid from jsonb_array_elements(coalesce(p_plan, '[]'::jsonb)) item
         )
   order by bp.starts_on, bp.id
     for update;
end;
$$;



create function app.payment_allocated(p_payment uuid) returns bigint
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(sum(
    case when kind = 'ALLOCATION' then amount_minor else -amount_minor end
  ), 0)::bigint
  from public.payment_allocations
  where payment_id = p_payment;
$$;



create function app.payment_available(p_payment uuid) returns bigint
    language sql stable security definer
    set search_path to ''
    as $$
  select case
    when p.status <> 'RECORDED' or p.kind <> 'PAYMENT' or p.historical then 0
    else p.amount_minor - app.payment_allocated(p.id) - app.payment_refunded(p.id)
  end
  from public.payments p
  where p.id = p_payment;
$$;



create function app.payment_refunded(p_payment uuid) returns bigint
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(sum(amount_minor), 0)::bigint
  from public.payments
  where parent_payment_id = p_payment
    and kind = 'REFUND'
    and status = 'RECORDED';
$$;

create function app.payment_extra_refunded(p_payment uuid) returns bigint
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(sum(extra_minor), 0)::bigint
  from public.payments
  where parent_payment_id = p_payment and kind = 'REFUND' and status = 'RECORDED';
$$;



create function app.period_allocated(p_period uuid) returns bigint
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(sum(
    case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end
  ), 0)::bigint
  from public.payment_allocations pa
  join public.payments p on p.id = pa.payment_id
  where pa.billing_period_id = p_period
    and p.status = 'RECORDED';
$$;



create function app.record_payment_core(p_agreement uuid, p_amount_minor bigint, p_paid_at timestamp with time zone, p_payment_method_id uuid, p_destination_account_id uuid, p_reference text, p_notes text, p_allocations jsonb, p_idempotency_key text, p_historical boolean) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
  v_agreement public.agreements;
  v_cached jsonb;
  v_request_hash text;
  v_payment uuid;
  v_transaction uuid;
  v_entry uuid;
  v_lot uuid;
  v_plan jsonb;
  v_item record;
  v_allocated bigint := 0;
  v_period public.billing_periods;
  v_result jsonb;
  v_occurred_on date;
  v_scope text := case when p_historical then 'import_historical_payment' else 'record_payment' end;
  v_actor uuid;
begin
  select * into v_agreement from public.agreements where id = p_agreement;
  if v_agreement.id is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  v_workspace := v_agreement.workspace_id;
  -- A proposal accepted by the CLIENT records the payment on the OWNER's
  -- behalf (0046): `accept_payment_proposal` marks the transaction with the
  -- OWNER who proposed it; every other caller must be the OWNER.
  if coalesce(nullif(current_setting('app.proposal_actor', true), ''), '') = '' then
    perform app.require_owner(v_workspace);
  end if;
  v_actor := coalesce(nullif(current_setting('app.proposal_actor', true), '')::uuid, auth.uid());

  v_request_hash := md5(concat_ws('|',
    p_agreement, p_amount_minor, p_paid_at, p_payment_method_id, p_destination_account_id,
    coalesce(p_reference, ''), coalesce(p_notes, ''), coalesce(p_allocations::text, 'auto'), p_historical
  ));
  v_cached := app.claim_idempotency(v_workspace, v_scope, p_idempotency_key, v_request_hash);
  if v_cached is not null then
    return v_cached;
  end if;

  if p_amount_minor <= 0 then
    raise exception 'invalid_amount|El importe debe ser mayor que cero.' using errcode = 'AP003';
  end if;

  if p_destination_account_id is null then
    raise exception 'account_required|Indica en qué cuenta has recibido el dinero.' using errcode = 'AP003';
  end if;

  if not exists (
    select 1 from public.accounts
    where id = p_destination_account_id and workspace_id = v_workspace and archived_at is null
  ) then
    raise exception 'account_not_found|La cuenta seleccionada no existe.' using errcode = 'AP002';
  end if;

  if p_payment_method_id is not null and not exists (
    select 1 from public.payment_methods where id = p_payment_method_id and workspace_id = v_workspace
  ) then
    raise exception 'method_not_found|El método de pago no existe.' using errcode = 'AP002';
  end if;

  v_occurred_on := (p_paid_at at time zone (select timezone from public.workspaces where id = v_workspace))::date;
  perform app.assert_month_open(v_workspace, v_occurred_on);

  insert into public.payments (
    workspace_id, agreement_id, kind, amount_minor, paid_at, payment_method_id,
    destination_account_id, reference, notes, historical, created_by
  )
  values (
    v_workspace, p_agreement, 'PAYMENT', p_amount_minor, p_paid_at, p_payment_method_id,
    p_destination_account_id, p_reference, p_notes, p_historical, v_actor
  )
  returning id into v_payment;

  if not p_historical then
    -- Allocations: explicit when provided, otherwise oldest-outstanding-first.
    v_plan := coalesce(
      p_allocations,
      (public.plan_payment_allocation(p_agreement, p_amount_minor)) -> 'allocations'
    );

    -- Deterministic lock order across every path that allocates (0050).
    perform app.lock_payment_periods(null, v_plan);

    for v_item in
      select (item ->> 'billing_period_id')::uuid as billing_period_id,
             (item ->> 'amount_minor')::bigint as amount_minor
      from jsonb_array_elements(v_plan) item
    loop
      if v_item.amount_minor <= 0 then
        raise exception 'invalid_allocation|Las asignaciones deben ser mayores que cero.' using errcode = 'AP003';
      end if;

      select * into v_period from public.billing_periods
      where id = v_item.billing_period_id for update;

      if v_period.id is null or v_period.agreement_id <> p_agreement then
        raise exception 'period_not_found|Una de las cuotas seleccionadas no existe.' using errcode = 'AP002';
      end if;
      if v_period.voided_at is not null then
        raise exception 'period_voided|No se puede asignar dinero a una cuota anulada.' using errcode = 'AP004';
      end if;

      insert into public.payment_allocations (
        workspace_id, payment_id, billing_period_id, amount_minor, created_by
      )
      values (v_workspace, v_payment, v_period.id, v_item.amount_minor, v_actor);

      v_allocated := v_allocated + v_item.amount_minor;
    end loop;

    if v_allocated > p_amount_minor then
      raise exception 'allocation_exceeds_payment|La asignación supera el importe del pago.' using errcode = 'AP007';
    end if;
  end if;

  -- Personal ledger mirror: one income, one entry, one funding lot (BR-75).
  insert into public.finance_transactions (
    workspace_id, type, occurred_on, occurred_at, description,
    source_id, gross_amount_minor, fee_amount_minor, net_amount_minor,
    payment_id, created_by
  )
  values (
    v_workspace, 'INCOME', v_occurred_on, p_paid_at,
    case when p_historical then 'Cobro del acuerdo (histórico)' else 'Cobro del acuerdo' end,
    app.client_work_source(v_workspace), p_amount_minor, 0, p_amount_minor,
    v_payment, v_actor
  )
  returning id into v_transaction;

  v_entry := app.add_entry(v_transaction, p_destination_account_id, p_amount_minor, v_occurred_on);
  v_lot := app.create_lot(v_entry, app.client_work_source(v_workspace), v_occurred_on, p_amount_minor);

  perform app.log_audit(
    v_workspace,
    case when p_historical then 'payment.imported' else 'payment.created' end,
    'payment', v_payment,
    format('Pago de %s €%s', to_char(p_amount_minor / 100.0, 'FM999G999D00'),
           case when p_historical then ' (histórico)' else '' end),
    jsonb_build_object('amount_minor', p_amount_minor, 'allocated_minor', v_allocated,
                       'historical', p_historical, 'reference', p_reference)
  );

  if v_agreement.client_user_id is not null and not p_historical
     and coalesce(nullif(current_setting('app.proposal_actor', true), ''), '') = '' then
    insert into public.notifications (
      workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link
    )
    values (
      v_workspace, v_agreement.client_user_id, 'PAYMENT_RECORDED', auth.uid(),
      'payment', v_payment,
      jsonb_build_object('amount_minor', p_amount_minor),
      '/cliente/pagos/' || v_payment::text
    );
  end if;

  v_result := jsonb_build_object(
    'payment_id', v_payment,
    'transaction_id', v_transaction,
    'lot_id', v_lot,
    'allocated_minor', v_allocated,
    'unallocated_minor', case when p_historical then 0 else p_amount_minor - v_allocated end
  );

  perform app.complete_idempotency(v_workspace, v_scope, p_idempotency_key, v_result);
  return v_result;
end;
$$;



create function app.refresh_billing_period_status() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_period uuid := coalesce(new.billing_period_id, old.billing_period_id);
begin
  update public.billing_periods bp
  set status = app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at)
  where bp.id = v_period
    and bp.status is distinct from
        app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at);
  return null;
end;
$$;



create function app.refresh_periods_of_payment() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  update public.billing_periods bp
  set status = app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at)
  where bp.id in (
    select distinct billing_period_id from public.payment_allocations where payment_id = new.id
  );
  return null;
end;
$$;



create function app.refuse_refund_of_month_total() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  if new.kind = 'REFUND' and exists (
    select 1 from public.payments p where p.id = new.parent_payment_id and p.month_total
  ) then
    raise exception 'historical_aggregate|Un total histórico del mes no se reembolsa: no consta qué pago concreto sería. Si el importe está mal, anúlalo e impórtalo de nuevo.'
      using errcode = 'AP004';
  end if;
  return new;
end;
$$;



create function public.import_historical_payment(p_agreement uuid, p_amount_minor bigint, p_paid_at timestamp with time zone, p_payment_method_id uuid, p_destination_account_id uuid, p_reference text, p_notes text default NULL::text, p_date_precision text default 'DAY'::text, p_month_total boolean default false) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_method_name text;
  v_account_name text;
  v_workspace uuid;
  v_existing public.payments;
  v_result jsonb;
  v_payment uuid;
begin
  if p_reference is null or length(btrim(p_reference)) < 8 then
    raise exception 'reference_required|Un pago histórico necesita una referencia estable (mínimo 8 caracteres).'
      using errcode = 'AP003';
  end if;

  if p_date_precision not in ('DAY', 'MONTH') then
    raise exception 'invalid_precision|La precisión de la fecha debe ser DAY o MONTH.' using errcode = 'AP003';
  end if;
  if p_month_total and p_date_precision <> 'MONTH' then
    raise exception 'invalid_precision|Un total mensual solo tiene precisión de mes.' using errcode = 'AP003';
  end if;

  if p_payment_method_id is not null
     and not app.method_fits_account(p_payment_method_id, p_destination_account_id)
  then
    select pm.name into v_method_name from public.payment_methods pm where pm.id = p_payment_method_id;
    select a.name into v_account_name from public.accounts a where a.id = p_destination_account_id;
    raise exception
      'method_account_mismatch|% no entra en la cuenta «%».',
      coalesce(v_method_name, 'Ese método'), coalesce(v_account_name, 'seleccionada')
      using errcode = 'AP003';
  end if;

  select workspace_id into v_workspace from public.agreements where id = p_agreement;

  -- The same reference already imported with other metadata is the same
  -- mistake as the same reference with other figures: stop, do not overwrite.
  select * into v_existing from public.payments
  where workspace_id = v_workspace and kind = 'PAYMENT' and historical and reference = btrim(p_reference);
  if v_existing.id is not null
     and (v_existing.date_precision <> p_date_precision or v_existing.month_total <> p_month_total)
  then
    raise exception 'idempotency_mismatch|Esa referencia ya está registrada con otra precisión de fecha. Revisa antes de repetir.'
      using errcode = 'AP006';
  end if;

  v_result := app.record_payment_core(
    p_agreement, p_amount_minor, p_paid_at, p_payment_method_id, p_destination_account_id,
    btrim(p_reference), p_notes, '[]'::jsonb,
    'historical:' || coalesce(v_workspace::text, '') || ':' || btrim(p_reference), true
  );

  v_payment := (v_result ->> 'payment_id')::uuid;
  if v_existing.id is null then
    update public.payments
    set date_precision = p_date_precision, month_total = p_month_total
    where id = v_payment;
    update public.finance_transactions
    set description = app.historical_description(p_date_precision, p_month_total)
    where payment_id = v_payment and type = 'INCOME';
  end if;

  return v_result || jsonb_build_object('date_precision', p_date_precision, 'month_total', p_month_total);
end;
$$;



create function public.plan_payment_allocation(p_agreement uuid, p_amount_minor bigint) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
  v_remaining bigint := p_amount_minor;
  v_period record;
  v_take bigint;
  v_plan jsonb := '[]'::jsonb;
begin
  select workspace_id into v_workspace from public.agreements where id = p_agreement;
  if v_workspace is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_workspace);

  -- Oldest outstanding week first. The allocated total per week is aggregated
  -- once, in the same expression `app.period_allocated` uses.
  for v_period in
    select bp.id, bp.starts_on, bp.ends_on, bp.amount_due_minor - al.net as outstanding
    from public.billing_periods bp
    cross join lateral (
      select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
      from public.payment_allocations pa
      join public.payments p on p.id = pa.payment_id
      where pa.billing_period_id = bp.id and p.status = 'RECORDED'
    ) al
    where bp.agreement_id = p_agreement
      and bp.voided_at is null
    order by bp.starts_on
  loop
    exit when v_remaining <= 0;
    continue when v_period.outstanding <= 0;

    v_take := least(v_remaining, v_period.outstanding);
    v_plan := v_plan || jsonb_build_object(
      'billing_period_id', v_period.id,
      'starts_on', v_period.starts_on,
      'ends_on', v_period.ends_on,
      'amount_minor', v_take
    );
    v_remaining := v_remaining - v_take;
  end loop;

  return jsonb_build_object(
    'allocations', v_plan,
    'unallocated_minor', v_remaining
  );
end;
$$;



create function public.reallocate_payment(p_payment uuid, p_allocations jsonb, p_reason text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_payment public.payments;
  v_workspace uuid;
  v_allocation record;
  v_item record;
  v_period public.billing_periods;
  v_before jsonb;
  v_allocated bigint := 0;
  v_revoked integer := 0;
  v_signed integer := 0;
begin
  select * into v_payment from public.payments where id = p_payment for update;
  if v_payment.id is null then
    raise exception 'payment_not_found|No hemos encontrado el pago.' using errcode = 'AP002';
  end if;
  v_workspace := v_payment.workspace_id;
  perform app.require_owner(v_workspace);

  if v_payment.status <> 'RECORDED' or v_payment.kind <> 'PAYMENT' then
    raise exception 'payment_not_reallocatable|Solo se puede reasignar un pago registrado.' using errcode = 'AP004';
  end if;
  if v_payment.historical then
    raise exception 'historical_payment_allocation|Un pago histórico no se asigna a cuotas.' using errcode = 'AP004';
  end if;

  -- Every week this payment touches, old allocations and new plan alike, is
  -- locked first in one deterministic order (0050).
  perform app.lock_payment_periods(p_payment, p_allocations);

  select coalesce(jsonb_agg(jsonb_build_object('billing_period_id', billing_period_id, 'amount_minor', net)), '[]'::jsonb)
    into v_before
  from (
    select pa.billing_period_id,
           sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) as net
    from public.payment_allocations pa
    where pa.payment_id = p_payment
    group by pa.billing_period_id
    having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) <> 0
  ) live;

  for v_allocation in
    select pa.id, pa.billing_period_id,
           pa.amount_minor - coalesce((
             select sum(r.amount_minor) from public.payment_allocations r
             where r.reverses_allocation_id = pa.id
           ), 0) as remaining
    from public.payment_allocations pa
    where pa.payment_id = p_payment and pa.kind = 'ALLOCATION'
  loop
    continue when v_allocation.remaining <= 0;
    insert into public.payment_allocations (
      workspace_id, payment_id, billing_period_id, kind, reverses_allocation_id, amount_minor, created_by
    )
    values (
      v_workspace, p_payment, v_allocation.billing_period_id, 'REVERSAL', v_allocation.id,
      v_allocation.remaining, auth.uid()
    );
  end loop;

  for v_item in
    select (item ->> 'billing_period_id')::uuid as billing_period_id,
           (item ->> 'amount_minor')::bigint as amount_minor
    from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb)) item
  loop
    if v_item.amount_minor <= 0 then
      raise exception 'invalid_allocation|Las asignaciones deben ser mayores que cero.' using errcode = 'AP003';
    end if;

    select * into v_period from public.billing_periods where id = v_item.billing_period_id for update;
    if v_period.id is null or v_period.agreement_id <> v_payment.agreement_id then
      raise exception 'period_not_found|Una de las cuotas seleccionadas no existe.' using errcode = 'AP002';
    end if;
    if v_period.voided_at is not null then
      raise exception 'period_voided|No se puede asignar dinero a una cuota anulada.' using errcode = 'AP004';
    end if;

    insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor, created_by)
    values (v_workspace, p_payment, v_period.id, v_item.amount_minor, auth.uid());

    v_allocated := v_allocated + v_item.amount_minor;
  end loop;

  if v_allocated + app.payment_refunded(p_payment) > v_payment.amount_minor then
    raise exception 'allocation_exceeds_payment|La asignación supera el dinero disponible del pago (importe menos reembolsos).'
      using errcode = 'AP007';
  end if;

  -- A pending request described the old distribution: nobody may sign it now.
  -- A signed one stays as history; the screens say it predates this change.
  with closed as (
    update public.payment_confirmation_requests r
       set revoked_at = now(), revoked_by = auth.uid(),
           revoke_reason = coalesce('Reparto modificado: ' || p_reason, 'Reparto del pago modificado')
     where r.payment_id = p_payment and r.revoked_at is null
       and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id)
       and not app.confirmation_matches_allocations(r.id)
    returning r.id
  )
  select count(*) into v_revoked from closed;

  select count(*) into v_signed
  from public.payment_confirmation_requests r
  join public.payment_confirmations c on c.request_id = r.id
  where r.payment_id = p_payment and r.revoked_at is null
    and not app.confirmation_matches_allocations(r.id);

  perform app.log_audit(
    v_workspace, 'payment.reallocated', 'payment', p_payment,
    format('Reparto del pago modificado: %s € asignados', to_char(v_allocated / 100.0, 'FM999G999D00')),
    jsonb_build_object('before', v_before, 'after', coalesce(p_allocations, '[]'::jsonb), 'reason', p_reason,
                       'confirmation_requests_revoked', v_revoked, 'signed_confirmations_superseded', v_signed)
  );

  return jsonb_build_object(
    'payment_id', p_payment,
    'allocated_minor', v_allocated,
    'unallocated_minor', v_payment.amount_minor - v_allocated - app.payment_refunded(p_payment),
    'confirmation_requests_revoked', v_revoked,
    'signed_confirmations_superseded', v_signed
  );
end;
$$;



create function public.record_payment(p_agreement uuid, p_amount_minor bigint, p_paid_at timestamp with time zone, p_payment_method_id uuid, p_destination_account_id uuid, p_reference text default NULL::text, p_notes text default NULL::text, p_allocations jsonb default NULL::jsonb, p_idempotency_key text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_method_name text;
  v_account_name text;
begin
  if p_payment_method_id is not null
     and p_destination_account_id is not null
     and not app.method_fits_account(p_payment_method_id, p_destination_account_id)
  then
    select pm.name into v_method_name from public.payment_methods pm where pm.id = p_payment_method_id;
    select a.name into v_account_name from public.accounts a where a.id = p_destination_account_id;
    raise exception
      'method_account_mismatch|% no entra en la cuenta «%». Elige la cuenta que corresponde al método, o usa el método «Otro».',
      coalesce(v_method_name, 'Ese método'), coalesce(v_account_name, 'seleccionada')
      using errcode = 'AP003';
  end if;

  return app.record_payment_core(
    p_agreement, p_amount_minor, p_paid_at, p_payment_method_id, p_destination_account_id,
    p_reference, p_notes, p_allocations, p_idempotency_key, false
  );
end;
$$;



create function public.record_refund(p_payment uuid, p_amount_minor bigint, p_refunded_at timestamp with time zone, p_reason text default NULL::text, p_idempotency_key text default NULL::text, p_extra_minor bigint default 0) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_original public.payments;
  v_workspace uuid;
  v_cached jsonb;
  v_refund uuid;
  v_remaining bigint;
  v_from_credit bigint := 0;
  v_allocation record;
  v_take bigint;
  v_transaction uuid;
  v_extra_transaction uuid;
  v_entry uuid;
  v_occurred_on date;
  v_result jsonb;
  v_extra bigint := coalesce(p_extra_minor, 0);
begin
  select * into v_original from public.payments where id = p_payment for update;
  if v_original.id is null then
    raise exception 'payment_not_found|No hemos encontrado el pago.' using errcode = 'AP002';
  end if;
  perform app.lock_payment_periods(p_payment, null);
  v_workspace := v_original.workspace_id;
  perform app.require_owner(v_workspace);

  v_cached := app.claim_idempotency(
    v_workspace, 'record_refund', p_idempotency_key,
    md5(concat_ws('|', p_payment, p_amount_minor, p_refunded_at, coalesce(p_reason, ''), v_extra))
  );
  if v_cached is not null then
    return v_cached;
  end if;

  if v_original.kind <> 'PAYMENT' then
    raise exception 'refund_of_refund|Solo se pueden reembolsar pagos.' using errcode = 'AP003';
  end if;
  if v_original.status = 'VOIDED' then
    raise exception 'payment_voided|El pago está anulado.' using errcode = 'AP004';
  end if;
  -- The rule (0054): a refund names its base part and its extra part
  -- explicitly. Nothing is guessed: the base never comes out of the extra
  -- and the extra never comes out of the base.
  if p_amount_minor < 0 or v_extra < 0 or p_amount_minor + v_extra <= 0 then
    raise exception 'invalid_amount|El importe debe ser mayor que cero.' using errcode = 'AP003';
  end if;
  if app.payment_refunded(p_payment) + p_amount_minor > v_original.amount_minor then
    raise exception 'refund_exceeds_payment|El reembolso supera el importe del pago original.'
      using errcode = 'AP007';
  end if;
  if app.payment_extra_refunded(p_payment) + v_extra > v_original.extra_minor then
    raise exception 'refund_exceeds_extra|El reembolso del extra supera el extra recibido.'
      using errcode = 'AP007';
  end if;

  v_occurred_on := (p_refunded_at at time zone (select timezone from public.workspaces where id = v_workspace))::date;
  perform app.assert_month_open(v_workspace, v_occurred_on);

  -- Spare credit first, measured before this refund exists.
  if p_amount_minor > 0 then
    v_from_credit := least(p_amount_minor, greatest(app.payment_available(p_payment), 0));
  end if;
  v_remaining := p_amount_minor - v_from_credit;

  insert into public.payments (
    workspace_id, agreement_id, kind, parent_payment_id, amount_minor, extra_minor, paid_at,
    payment_method_id, destination_account_id, notes, created_by
  )
  values (
    v_workspace, v_original.agreement_id, 'REFUND', p_payment, p_amount_minor, v_extra, p_refunded_at,
    v_original.payment_method_id, v_original.destination_account_id, p_reason, auth.uid()
  )
  returning id into v_refund;

  -- Then the installments, most recent first.
  for v_allocation in
    select pa.id, pa.billing_period_id,
           pa.amount_minor - coalesce((
             select sum(r.amount_minor) from public.payment_allocations r
             where r.reverses_allocation_id = pa.id
           ), 0) as remaining
    from public.payment_allocations pa
    join public.billing_periods bp on bp.id = pa.billing_period_id
    where pa.payment_id = p_payment and pa.kind = 'ALLOCATION'
    order by pa.created_at desc, bp.starts_on desc
  loop
    exit when v_remaining <= 0;
    continue when v_allocation.remaining <= 0;

    v_take := least(v_remaining, v_allocation.remaining);

    insert into public.payment_allocations (
      workspace_id, payment_id, billing_period_id, kind, reverses_allocation_id,
      amount_minor, refund_id, created_by
    )
    values (
      v_workspace, p_payment, v_allocation.billing_period_id, 'REVERSAL', v_allocation.id,
      v_take, v_refund, auth.uid()
    );

    v_remaining := v_remaining - v_take;
  end loop;

  -- Ledger side: money leaves the account it arrived in. The base part gives
  -- back the client's own money; the extra part gives back the extra's lot.
  if p_amount_minor > 0 then
    insert into public.finance_transactions (
      workspace_id, type, occurred_on, occurred_at, description,
      gross_amount_minor, fee_amount_minor, net_amount_minor, payment_id, created_by
    )
    values (
      v_workspace, 'REFUND', v_occurred_on, p_refunded_at, 'Reembolso al cliente',
      p_amount_minor, 0, p_amount_minor, v_refund, auth.uid()
    )
    returning id into v_transaction;

    v_entry := app.add_entry(v_transaction, v_original.destination_account_id, -p_amount_minor, v_occurred_on);

    if coalesce((
        select remaining_minor from public.source_available_funds
        where account_id = v_original.destination_account_id
          and source_id = app.client_work_source(v_workspace)
      ), 0) >= p_amount_minor
    then
      perform app.consume_funds(v_entry, p_amount_minor, jsonb_build_array(jsonb_build_object(
        'source_id', app.client_work_source(v_workspace), 'amount_minor', p_amount_minor
      )));
    else
      perform app.consume_funds(v_entry, p_amount_minor, null);
    end if;
  end if;

  if v_extra > 0 then
    insert into public.finance_transactions (
      workspace_id, type, occurred_on, occurred_at, description,
      gross_amount_minor, fee_amount_minor, net_amount_minor, payment_id, mirror_part, created_by
    )
    values (
      v_workspace, 'REFUND', v_occurred_on, p_refunded_at, 'Reembolso de extra al cliente',
      v_extra, 0, v_extra, v_refund, 'EXTRA', auth.uid()
    )
    returning id into v_extra_transaction;

    v_entry := app.add_entry(v_extra_transaction, v_original.destination_account_id, -v_extra, v_occurred_on);

    if coalesce((
        select remaining_minor from public.source_available_funds
        where account_id = v_original.destination_account_id
          and source_id = app.extra_source(v_workspace)
      ), 0) >= v_extra
    then
      perform app.consume_funds(v_entry, v_extra, jsonb_build_array(jsonb_build_object(
        'source_id', app.extra_source(v_workspace), 'amount_minor', v_extra
      )));
    else
      perform app.consume_funds(v_entry, v_extra, null);
    end if;
  end if;

  -- A pending request described the payment before this refund: nobody may sign it now (0051).
  update public.payment_confirmation_requests r
     set revoked_at = now(), revoked_by = auth.uid(),
         revoke_reason = coalesce('Reembolso registrado: ' || p_reason, 'Reembolso registrado')
   where r.payment_id = p_payment and r.revoked_at is null
     and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id);

  perform app.log_audit(
    v_workspace, 'payment.refunded', 'payment', p_payment,
    format('Reembolso de %s €%s', to_char(p_amount_minor / 100.0, 'FM999G999D00'),
           case when v_extra > 0 then format(' y %s € de extra', to_char(v_extra / 100.0, 'FM999G999D00')) else '' end),
    jsonb_build_object('refund_id', v_refund, 'amount_minor', p_amount_minor, 'extra_minor', v_extra, 'reason', p_reason,
                       'from_credit_minor', v_from_credit, 'reversed_minor', p_amount_minor - v_from_credit - v_remaining)
  );

  v_result := jsonb_build_object(
    'refund_id', v_refund,
    'transaction_id', v_transaction,
    'extra_transaction_id', v_extra_transaction,
    'from_credit_minor', v_from_credit,
    'reversed_minor', p_amount_minor - v_from_credit - v_remaining,
    'extra_minor', v_extra
  );

  perform app.complete_idempotency(v_workspace, 'record_refund', p_idempotency_key, v_result);
  return v_result;
end;
$$;



create function public.set_historical_payment_precision(p_payment uuid, p_date_precision text, p_month_total boolean default false) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_payment public.payments;
begin
  select * into v_payment from public.payments where id = p_payment for update;
  if v_payment.id is null then
    raise exception 'payment_not_found|No hemos encontrado el pago.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_payment.workspace_id);

  if not v_payment.historical then
    raise exception 'not_historical|Solo un pago histórico puede llevar precisión de fecha.' using errcode = 'AP004';
  end if;
  if p_date_precision not in ('DAY', 'MONTH') or (p_month_total and p_date_precision <> 'MONTH') then
    raise exception 'invalid_precision|La precisión de la fecha debe ser DAY o MONTH; un total mensual es de mes.'
      using errcode = 'AP003';
  end if;
  if v_payment.date_precision = 'MONTH' and p_date_precision = 'DAY' then
    raise exception 'precision_cannot_increase|Este pago se importó sabiendo solo el mes; su fecha es un ancla, no un día. Para registrar el día real, anúlalo e impórtalo de nuevo con la fecha.'
      using errcode = 'AP004';
  end if;
  if v_payment.month_total and not p_month_total then
    raise exception 'precision_cannot_increase|Esta fila es el total del mes; no consta que sea un pago concreto. Para registrar pagos individuales, anúlala e impórtalos con sus referencias.'
      using errcode = 'AP004';
  end if;

  if v_payment.date_precision = p_date_precision and v_payment.month_total = p_month_total then
    return jsonb_build_object('payment_id', p_payment, 'changed', false);
  end if;

  update public.payments
  set date_precision = p_date_precision, month_total = p_month_total
  where id = p_payment;

  update public.finance_transactions
  set description = app.historical_description(p_date_precision, p_month_total)
  where payment_id = p_payment and type = 'INCOME';

  perform app.log_audit(
    v_payment.workspace_id, 'payment.precision_set', 'payment', p_payment,
    'Precisión de la fecha del pago histórico actualizada',
    jsonb_build_object(
      'before', jsonb_build_object('date_precision', v_payment.date_precision, 'month_total', v_payment.month_total),
      'after', jsonb_build_object('date_precision', p_date_precision, 'month_total', p_month_total),
      'reference', v_payment.reference
    )
  );

  return jsonb_build_object('payment_id', p_payment, 'changed', true);
end;
$$;



create function public.settle_history(p_agreement uuid, p_through date) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
  v_payment record;
  v_period record;
  v_remaining bigint;
  v_take bigint;
  v_applied bigint := 0;
  v_lines jsonb := '[]'::jsonb;
  v_uncovered integer;
  v_leftover bigint;
begin
  select workspace_id into v_workspace from public.agreements where id = p_agreement;
  if v_workspace is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_workspace);

  -- Transaction-local. The trigger that forbids allocating a historical
  -- payment is deferred to commit, so the flag must still be on then; it
  -- dies with the transaction.
  perform set_config('app.settling_history', 'on', true);

  for v_payment in
    select p.id, p.amount_minor, p.paid_at
    from public.payments p
    where p.agreement_id = p_agreement and p.historical and p.kind = 'PAYMENT' and p.status = 'RECORDED'
    order by p.paid_at, p.created_at
    for update
  loop
    v_remaining := v_payment.amount_minor - app.payment_allocated(v_payment.id);
    continue when v_remaining <= 0;

    for v_period in
      select bp.id, bp.starts_on, bp.ends_on, bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
      from public.billing_periods bp
      where bp.agreement_id = p_agreement and bp.voided_at is null and bp.ends_on <= p_through
      order by bp.starts_on
      for update
    loop
      exit when v_remaining <= 0;
      continue when v_period.outstanding <= 0;
      v_take := least(v_remaining, v_period.outstanding);
      insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor, created_by)
      values (v_workspace, v_payment.id, v_period.id, v_take, auth.uid());
      v_remaining := v_remaining - v_take;
      v_applied := v_applied + v_take;
      v_lines := v_lines || jsonb_build_object('payment_id', v_payment.id, 'billing_period_id', v_period.id,
                                               'starts_on', v_period.starts_on, 'amount_minor', v_take);
    end loop;
  end loop;

  select count(*) into v_uncovered
  from public.billing_periods bp
  where bp.agreement_id = p_agreement and bp.voided_at is null and bp.ends_on <= p_through
    and app.period_allocated(bp.id) < bp.amount_due_minor;

  select coalesce(sum(p.amount_minor - app.payment_allocated(p.id)), 0) into v_leftover
  from public.payments p
  where p.agreement_id = p_agreement and p.historical and p.kind = 'PAYMENT' and p.status = 'RECORDED';

  if v_applied > 0 then
    perform app.log_audit(
      v_workspace, 'history.settled', 'agreement', p_agreement,
      format('Histórico aplicado a las cuotas hasta el %s: %s €', to_char(p_through, 'DD/MM/YYYY'),
             to_char(v_applied / 100.0, 'FM999G999D00')),
      jsonb_build_object('through', p_through, 'applied_minor', v_applied, 'lines', v_lines,
                         'weeks_uncovered', v_uncovered, 'history_left_minor', v_leftover)
    );
  end if;

  return jsonb_build_object('applied_minor', v_applied, 'weeks_uncovered', v_uncovered,
                            'history_left_minor', v_leftover, 'lines', v_lines);
end;
$$;



create function public.void_payment(p_payment uuid, p_reason text default NULL::text, p_idempotency_key text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_payment public.payments;
  v_workspace uuid;
  v_cached jsonb;
  v_allocation record;
  v_mirror public.finance_transactions;
  v_entry public.finance_entries;
  v_result jsonb;
  v_revoked integer := 0;
  v_occurred_on date;
  v_mirror_type public.transaction_type;
begin
  select * into v_payment from public.payments where id = p_payment for update;
  if v_payment.id is null then
    raise exception 'payment_not_found|No hemos encontrado el pago.' using errcode = 'AP002';
  end if;
  perform app.lock_payment_periods(p_payment, null);
  v_workspace := v_payment.workspace_id;
  perform app.require_owner(v_workspace);

  v_cached := app.claim_idempotency(
    v_workspace, 'void_payment', p_idempotency_key, md5(concat_ws('|', p_payment, coalesce(p_reason, '')))
  );
  if v_cached is not null then
    return v_cached;
  end if;

  if v_payment.status = 'VOIDED' then
    raise exception 'payment_voided|El pago ya está anulado.' using errcode = 'AP004';
  end if;

  v_occurred_on := (v_payment.paid_at at time zone (select timezone from public.workspaces where id = v_workspace))::date;
  perform app.assert_month_open(v_workspace, v_occurred_on);

  if v_payment.kind = 'PAYMENT' then
    if app.payment_refunded(p_payment) > 0 or app.payment_extra_refunded(p_payment) > 0 then
      raise exception 'payment_has_refunds|Este pago tiene reembolsos. Anúlalos primero.' using errcode = 'AP004';
    end if;

    for v_allocation in
      select pa.id, pa.billing_period_id,
             pa.amount_minor - coalesce((
               select sum(r.amount_minor) from public.payment_allocations r
               where r.reverses_allocation_id = pa.id
             ), 0) as remaining
      from public.payment_allocations pa
      where pa.payment_id = p_payment and pa.kind = 'ALLOCATION'
    loop
      continue when v_allocation.remaining <= 0;
      insert into public.payment_allocations (
        workspace_id, payment_id, billing_period_id, kind, reverses_allocation_id,
        amount_minor, created_by
      )
      values (
        v_workspace, p_payment, v_allocation.billing_period_id, 'REVERSAL', v_allocation.id,
        v_allocation.remaining, auth.uid()
      );
    end loop;

    with closed as (
      update public.payment_confirmation_requests r
         set revoked_at = now(), revoked_by = auth.uid(),
             revoke_reason = coalesce('Pago anulado: ' || p_reason, 'Pago anulado')
       where r.payment_id = p_payment and r.revoked_at is null
      returning r.id
    )
    select count(*) into v_revoked from closed;

    v_mirror_type := 'INCOME';
  else
    for v_allocation in
      select pa.billing_period_id, pa.amount_minor
      from public.payment_allocations pa
      where pa.refund_id = p_payment and pa.kind = 'REVERSAL'
    loop
      insert into public.payment_allocations (
        workspace_id, payment_id, billing_period_id, kind, amount_minor, refund_id, created_by
      )
      values (
        v_workspace, v_payment.parent_payment_id, v_allocation.billing_period_id, 'ALLOCATION',
        v_allocation.amount_minor, p_payment, auth.uid()
      );
    end loop;

    v_mirror_type := 'REFUND';
  end if;

  -- Reverse every ledger mirror of the payment: the base income and, when the
  -- CLIENT signed one, the extra (0054). Same rule for a refund's two rows.
  for v_mirror in
    select * from public.finance_transactions
    where payment_id = p_payment and status = 'ACTIVE' and type = v_mirror_type
    order by created_at
  loop
    for v_entry in select * from public.finance_entries where transaction_id = v_mirror.id loop
      if v_entry.amount_minor > 0 then
        perform app.revoke_lots_of_entry(v_entry.id);
      else
        perform app.release_funds(v_entry.id);
      end if;
    end loop;

    update public.finance_transactions
    set status = 'VOIDED', voided_at = now(), voided_by = auth.uid()
    where id = v_mirror.id;
  end loop;

  update public.payments
  set status = 'VOIDED', voided_at = now(), void_reason = p_reason, voided_by = auth.uid()
  where id = p_payment;

  perform app.log_audit(
    v_workspace,
    case when v_payment.kind = 'REFUND' then 'refund.voided' else 'payment.voided' end,
    'payment', p_payment,
    case when v_payment.kind = 'REFUND' then 'Reembolso anulado' else 'Pago anulado' end,
    jsonb_build_object('reason', p_reason, 'kind', v_payment.kind,
                       'parent_payment_id', v_payment.parent_payment_id,
                       'amount_minor', v_payment.amount_minor, 'extra_minor', v_payment.extra_minor,
                       'confirmation_requests_revoked', v_revoked)
  );

  v_result := jsonb_build_object('payment_id', p_payment, 'status', 'VOIDED', 'kind', v_payment.kind);
  perform app.complete_idempotency(v_workspace, 'void_payment', p_idempotency_key, v_result);
  return v_result;
end;
$$;


create function app.receipt_payload(p_payment uuid) returns jsonb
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

create function public.create_payment_receipt_link(p_payment uuid, p_token text, p_expires_in_days integer default 30)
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

create function public.revoke_payment_receipt_link(p_payment uuid) returns jsonb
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

create function public.receipt_by_token(p_token text) returns jsonb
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

create function public.payment_receipt(p_payment uuid) returns jsonb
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

create table public.payment_allocations (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    payment_id uuid not null,
    billing_period_id uuid not null,
    kind public.allocation_kind default 'ALLOCATION'::public.allocation_kind not null,
    reverses_allocation_id uuid,
    amount_minor public.money_minor not null,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    refund_id uuid,
    constraint payment_allocations_amount_minor_check check (((amount_minor)::bigint > 0)),
    constraint payment_allocations_reversal_consistency check (((kind = 'REVERSAL'::public.allocation_kind) = (reverses_allocation_id is not null)))
);

create table public.payments (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    agreement_id uuid not null,
    kind public.payment_kind default 'PAYMENT'::public.payment_kind not null,
    parent_payment_id uuid,
    amount_minor public.money_minor not null,
    currency public.currency_code default 'EUR' not null,
    paid_at timestamp with time zone not null,
    payment_method_id uuid,
    destination_account_id uuid,
    reference text,
    notes text,
    status public.payment_status default 'RECORDED'::public.payment_status not null,
    voided_at timestamp with time zone,
    void_reason text,
    voided_by uuid,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    historical boolean default false not null,
    date_precision text default 'DAY'::text not null,
    month_total boolean default false not null,
    extra_minor public.money_minor default 0 not null,
    constraint payments_amount_minor_check check ((((amount_minor)::bigint > 0) or ((kind = 'REFUND'::public.payment_kind) and ((extra_minor)::bigint > 0) and ((amount_minor)::bigint = 0)))),
    constraint payments_extra_minor_check check (((extra_minor)::bigint >= 0)),
    constraint payments_date_precision_check check ((date_precision = any (array['DAY'::text, 'MONTH'::text]))),
    constraint payments_historical_metadata check (((historical or ((date_precision = 'DAY'::text) and (not month_total))) and ((not month_total) or (date_precision = 'MONTH'::text)))),
    constraint payments_notes_check check (((notes is null) or (length(notes) <= 2000))),
    constraint payments_reference_check check (((reference is null) or (length(reference) <= 120))),
    constraint payments_refund_needs_parent check (((kind = 'REFUND'::public.payment_kind) = (parent_payment_id is not null))),
    constraint payments_void_consistency check (((status = 'VOIDED'::public.payment_status) = (voided_at is not null))),
    constraint payments_void_reason_length check (((void_reason is null) or (length(void_reason) <= 500)))
);

comment on column public.payments.date_precision is 'DAY: paid_at is the real day. MONTH: only the month is known; paid_at is an anchor inside it and is never shown as a day.';

comment on column public.payments.month_total is 'True when the row documents the month''s total received by that method and the number of individual payments is unknown.';

comment on column public.payments.extra_minor is 'Voluntary extra declared by the CLIENT when signing (PAYMENT) or returned (REFUND). Never part of the debt: it does not allocate (0054).';

alter table only public.payment_allocations
    add constraint payment_allocations_pkey primary key (id);

alter table only public.payments
    add constraint payments_pkey primary key (id);


create table public.payment_receipt_links (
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


create unique index payment_receipt_links_token on public.payment_receipt_links using btree (token_hash);

create unique index payment_receipt_links_live on public.payment_receipt_links using btree (payment_id) where (revoked_at is null);

create index payment_receipt_links_payment_fk on public.payment_receipt_links using btree (payment_id);

create index payment_receipt_links_workspace_fk on public.payment_receipt_links using btree (workspace_id);

create index payments_created_by_fk on public.payments using btree (created_by);

create index payment_allocations_reverses_allocation_id_fk on public.payment_allocations using btree (reverses_allocation_id);

create index payment_allocations_created_by_fk on public.payment_allocations using btree (created_by);

create index payments_voided_by_fk on public.payments using btree (voided_by);

create index payments_payment_method_id_fk on public.payments using btree (payment_method_id);

create index payment_allocations_workspace_id_fk on public.payment_allocations using btree (workspace_id);

create index payments_destination_account_id_fk on public.payments using btree (destination_account_id);

create index payment_allocations_payment on public.payment_allocations using btree (payment_id);

create index payment_allocations_period on public.payment_allocations using btree (billing_period_id);

create index payment_allocations_refund on public.payment_allocations using btree (refund_id) where (refund_id is not null);

create index payments_agreement on public.payments using btree (agreement_id, paid_at desc);

create index payments_parent on public.payments using btree (parent_payment_id) where (parent_payment_id is not null);

create index payments_recent on public.payments using btree (workspace_id, paid_at desc);

create constraint trigger payment_allocations_limits after insert or delete or update on public.payment_allocations deferrable initially deferred for each row execute function app.check_payment_allocation_limits();

create trigger payment_allocations_operational_mode before insert or delete or update on public.payment_allocations for each statement execute function app.guard_operational_mode();

create trigger payment_allocations_refresh_status after insert or delete or update on public.payment_allocations for each row execute function app.refresh_billing_period_status();

create trigger payments_no_refund_of_month_total before insert on public.payments for each row when ((new.kind = 'REFUND'::public.payment_kind)) execute function app.refuse_refund_of_month_total();

create trigger payments_operational_mode before insert or delete or update on public.payments for each statement execute function app.guard_operational_mode();

create trigger payments_refresh_periods after update of status on public.payments for each row when ((old.status is distinct from new.status)) execute function app.refresh_periods_of_payment();

create constraint trigger payments_refund_limits after insert or update on public.payments deferrable initially deferred for each row execute function app.check_refund_limits();

create trigger payments_touch before update on public.payments for each row execute function app.touch_updated_at();

alter table only public.finance_transactions
    add constraint finance_transactions_payment_id_fkey foreign key (payment_id) references public.payments(id) on delete restrict;

alter table only public.payment_allocations
    add constraint payment_allocations_billing_period_id_fkey foreign key (billing_period_id) references public.billing_periods(id) on delete restrict;

alter table only public.payment_allocations
    add constraint payment_allocations_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.payment_allocations
    add constraint payment_allocations_payment_id_fkey foreign key (payment_id) references public.payments(id) on delete restrict;

alter table only public.payment_allocations
    add constraint payment_allocations_refund_id_fkey foreign key (refund_id) references public.payments(id) on delete restrict;

alter table only public.payment_allocations
    add constraint payment_allocations_reverses_allocation_id_fkey foreign key (reverses_allocation_id) references public.payment_allocations(id) on delete restrict;

alter table only public.payment_allocations
    add constraint payment_allocations_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.payments
    add constraint payments_agreement_id_fkey foreign key (agreement_id) references public.agreements(id) on delete restrict;

alter table only public.payments
    add constraint payments_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.payments
    add constraint payments_destination_account_fk foreign key (destination_account_id) references public.accounts(id) on delete restrict;

alter table only public.payments
    add constraint payments_parent_payment_id_fkey foreign key (parent_payment_id) references public.payments(id) on delete restrict;

alter table only public.payments
    add constraint payments_payment_method_id_fkey foreign key (payment_method_id) references public.payment_methods(id) on delete restrict;

alter table only public.payments
    add constraint payments_voided_by_fkey foreign key (voided_by) references public.profiles(id) on delete restrict;

alter table only public.payments
    add constraint payments_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

-- «Ya te he pagado» (0060): the CLIENT's notice, never a payment.

create table public.payment_notices (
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

create index payment_notices_agreement on public.payment_notices using btree (agreement_id, created_at desc);
-- One open notice for the same money, enforced where two taps cannot race past it (0062).
create unique index payment_notices_open_unique on public.payment_notices using btree (agreement_id, amount_minor, paid_on) where ((resolved_at is null) and (dismissed_at is null));
create index payment_notices_workspace_id_fk on public.payment_notices using btree (workspace_id);
create index payment_notices_client_user_id_fk on public.payment_notices using btree (client_user_id);
create index payment_notices_payment_method_id_fk on public.payment_notices using btree (payment_method_id);
create index payment_notices_resolved_payment_id_fk on public.payment_notices using btree (resolved_payment_id);
create index payment_notices_resolved_by_fk on public.payment_notices using btree (resolved_by);
create index payment_notices_dismissed_by_fk on public.payment_notices using btree (dismissed_by);

-- 0064: a «ya te he pagado» still waiting for the OWNER. While there is one,
-- nobody is reminded to pay or to collect: the OWNER already has it in hand.
create function app.agreement_has_open_notice(p_agreement uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.payment_notices n
    where n.agreement_id = p_agreement and n.resolved_at is null and n.dismissed_at is null
  );
$$;

create function app.guard_payment_notice() returns trigger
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


create function public.client_payment_methods() returns table(id uuid, name text)
    language sql stable security definer
    set search_path to ''
    as $$
  select pm.id, pm.name
  from public.payment_methods pm
  where pm.active and pm.archived_at is null
    and app.is_member(pm.workspace_id)
  order by pm.sort_order, pm.name;
$$;


create function public.submit_payment_notice(p_amount_minor bigint, p_paid_on date, p_payment_method_id uuid default null, p_note text default null, p_proof_upload uuid default null) returns jsonb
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


create function public.resolve_payment_notice(p_notice uuid, p_payment uuid) returns jsonb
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


create function public.dismiss_payment_notice(p_notice uuid, p_reason text) returns jsonb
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


create trigger payment_notices_guard before delete or update on public.payment_notices for each row execute function app.guard_payment_notice();
create trigger payment_notices_operational_mode before insert or delete or update on public.payment_notices for each statement execute function app.guard_operational_mode();
