-- 0061 · «Cuota», no «semana», en los mensajes de la base de datos
--
-- La interfaz dejó de decir «semana» (Fase 1), pero 13 errores que la base de
-- datos devuelve y que se ven tal cual en los avisos seguían diciéndolo
-- («Esta semana tiene pagos asignados», «No se puede asignar dinero a una
-- semana anulada», «No puedes publicar una semana vacía»…), igual que los
-- resúmenes de auditoría «Semana dd/mm – dd/mm anulada/publicada»
-- (hallazgo B1 de la auditoría del 2026-09-24).
--
-- Solo cambia el texto: mismas firmas, mismos códigos (`period_voided|…`,
-- `AP004`…), así que el código que reconoce estos errores no cambia.
-- `create or replace` conserva los permisos de cada función. Los resúmenes de
-- auditoría ya escritos no se tocan: son historia.

set check_function_bodies = off;

create or replace function public.void_billing_period(p_period uuid, p_reason text default NULL::text) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_period public.billing_periods;
  v_allocated bigint;
begin
  select * into v_period from public.billing_periods where id = p_period for update;
  if v_period.id is null then
    raise exception 'period_not_found|No hemos encontrado la cuota.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_period.workspace_id);

  v_allocated := app.period_allocated(p_period);
  if v_allocated <> 0 then
    raise exception 'period_has_payments|Esta cuota tiene pagos asignados. Reasígnalos antes de anularla.'
      using errcode = 'AP004';
  end if;

  update public.billing_periods
  set status = 'VOID', voided_at = now(), void_reason = p_reason, voided_by = auth.uid()
  where id = p_period;

  perform app.log_audit(
    v_period.workspace_id, 'period.voided', 'billing_period', p_period,
    format('Cuota %s – %s anulada', to_char(v_period.starts_on, 'DD/MM'), to_char(v_period.ends_on, 'DD/MM')),
    jsonb_build_object('reason', p_reason)
  );
end;
$$;

create or replace function app.check_payment_allocation_limits() returns trigger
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

create or replace function app.record_payment_core(p_agreement uuid, p_amount_minor bigint, p_paid_at timestamp with time zone, p_payment_method_id uuid, p_destination_account_id uuid, p_reference text, p_notes text, p_allocations jsonb, p_idempotency_key text, p_historical boolean) returns jsonb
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

create or replace function public.reallocate_payment(p_payment uuid, p_allocations jsonb, p_reason text default NULL::text) returns jsonb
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

create or replace function public.settle_history(p_agreement uuid, p_through date) returns jsonb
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

create or replace function app.assert_report_attachment(p_workspace uuid, p_attachment uuid) returns void
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  if not exists (
    select 1 from public.attachments a
    where a.id = p_attachment
      and a.workspace_id = p_workspace
      and a.deleted_at is null
      and a.archived_at is null
      and a.current_version_id is not null
  ) then
    raise exception 'attachment_not_available|Uno de los archivos del informe ya no está disponible.' using errcode = 'AP002';
  end if;
end;
$$;

create or replace function public.ensure_weekly_report(p_billing_period uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_period public.billing_periods;
  v_report uuid;
begin
  select * into v_period from public.billing_periods where id = p_billing_period;
  if v_period.id is null then
    raise exception 'period_not_found|No hemos encontrado la cuota.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_period.workspace_id);

  select id into v_report from public.weekly_reports where billing_period_id = p_billing_period;
  if v_report is not null then
    return v_report;
  end if;

  insert into public.weekly_reports (workspace_id, billing_period_id, created_by, updated_by)
  values (v_period.workspace_id, p_billing_period, auth.uid(), auth.uid())
  returning id into v_report;

  return v_report;
end;
$$;

create or replace function public.publish_weekly_report(p_report uuid, p_expected_version integer default NULL::integer, p_idempotency_key text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_report public.weekly_reports;
  v_period public.billing_periods;
  v_agreement public.agreements;
  v_cached jsonb;
  v_version uuid;
  v_number integer;
  v_hash text;
  v_block record;
  v_attachment_version uuid;
  v_previous uuid;
  v_result jsonb;
begin
  select * into v_report from public.weekly_reports where id = p_report for update;
  if v_report.id is null then
    raise exception 'report_not_found|No hemos encontrado el informe.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_report.workspace_id);

  if p_expected_version is not null and v_report.draft_version <> p_expected_version then
    raise exception 'version_conflict|Este informe se ha modificado desde otro dispositivo.'
      using errcode = 'AP005';
  end if;

  v_hash := app.report_content_hash(p_report);

  v_cached := app.claim_idempotency(
    v_report.workspace_id, 'publish_weekly_report', p_idempotency_key, md5(concat_ws('|', p_report, v_hash))
  );
  if v_cached is not null then
    return v_cached;
  end if;

  if not exists (select 1 from public.weekly_report_blocks where report_id = p_report) then
    raise exception 'empty_report|No puedes publicar un informe vacío.' using errcode = 'AP003';
  end if;

  if v_report.last_published_hash is not distinct from v_hash then
    raise exception 'nothing_to_publish|No hay cambios que publicar.' using errcode = 'AP004';
  end if;

  select id into v_previous from public.weekly_report_versions
  where report_id = p_report and status = 'PUBLISHED';

  if v_previous is not null then
    update public.weekly_report_versions
    set status = 'SUPERSEDED', superseded_at = now()
    where id = v_previous;
  end if;

  select coalesce(max(version_number), 0) + 1 into v_number
  from public.weekly_report_versions where report_id = p_report;

  insert into public.weekly_report_versions (
    workspace_id, report_id, version_number, title_snapshot, content_hash, published_by
  )
  values (v_report.workspace_id, p_report, v_number, v_report.title, v_hash, auth.uid())
  returning id into v_version;

  for v_block in
    select * from public.weekly_report_blocks where report_id = p_report order by position
  loop
    v_attachment_version := null;

    if v_block.attachment_id is not null then
      -- Checked on save; checked again here because a file can be deleted
      -- between the two, and because a row can be written by other means.
      perform app.assert_report_attachment(v_report.workspace_id, v_block.attachment_id);

      select current_version_id into v_attachment_version
      from public.attachments where id = v_block.attachment_id and workspace_id = v_report.workspace_id;

      update public.attachments
      set visibility = 'SHARED'
      where id = v_block.attachment_id and workspace_id = v_report.workspace_id and visibility = 'PRIVATE';

      if found then
        perform app.log_audit(
          v_report.workspace_id, 'attachment.shared', 'attachment', v_block.attachment_id,
          'Archivo compartido al publicar', '{}'::jsonb
        );
      end if;
    end if;

    insert into public.weekly_report_version_blocks (
      workspace_id, version_id, position, type, content, attachment_version_id
    )
    values (
      v_report.workspace_id, v_version, v_block.position, v_block.type, v_block.content, v_attachment_version
    );
  end loop;

  update public.weekly_reports
  set published_version_id = v_version, last_published_hash = v_hash
  where id = p_report;

  select * into v_period from public.billing_periods where id = v_report.billing_period_id;
  select * into v_agreement from public.agreements where id = v_period.agreement_id;

  perform app.log_audit(
    v_report.workspace_id, 'week.published', 'weekly_report_version', v_version,
    format('Cuota %s – %s publicada (v%s)',
           to_char(v_period.starts_on, 'DD/MM'), to_char(v_period.ends_on, 'DD/MM'), v_number),
    jsonb_build_object('version_number', v_number, 'report_id', p_report)
  );

  if v_agreement.client_user_id is not null then
    insert into public.notifications (
      workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link
    )
    values (
      v_report.workspace_id, v_agreement.client_user_id,
      (case when v_number = 1 then 'WEEK_PUBLISHED' else 'WEEK_UPDATED' end)::public.notification_type,
      auth.uid(), 'weekly_report_version', v_version,
      jsonb_build_object('version_number', v_number, 'starts_on', v_period.starts_on, 'ends_on', v_period.ends_on),
      '/cliente/semanas/' || v_period.id
    );
  end if;

  v_result := jsonb_build_object('version_id', v_version, 'version_number', v_number);
  perform app.complete_idempotency(v_report.workspace_id, 'publish_weekly_report', p_idempotency_key, v_result);
  return v_result;
end;
$$;

create or replace function public.save_weekly_report_draft(p_report uuid, p_expected_version integer, p_title text, p_blocks jsonb) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_report public.weekly_reports;
  v_item record;
  v_position integer := 0;
  v_hash text;
begin
  select * into v_report from public.weekly_reports where id = p_report for update;
  if v_report.id is null then
    raise exception 'report_not_found|No hemos encontrado el informe.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_report.workspace_id);

  if v_report.draft_version <> p_expected_version then
    raise exception 'version_conflict|Este informe se ha modificado desde otro dispositivo.'
      using errcode = 'AP005';
  end if;

  if p_title is not null and length(p_title) > 160 then
    raise exception 'title_too_long|El título es demasiado largo.' using errcode = 'AP003';
  end if;
  if jsonb_array_length(coalesce(p_blocks, '[]'::jsonb)) > 200 then
    raise exception 'too_many_blocks|El informe tiene demasiados bloques.' using errcode = 'AP003';
  end if;

  delete from public.weekly_report_blocks where report_id = p_report;

  for v_item in
    select (item ->> 'type')::public.report_block_type as type,
           coalesce(item -> 'content', '{}'::jsonb) as content,
           nullif(item ->> 'attachment_id', '')::uuid as attachment_id
    from jsonb_array_elements(coalesce(p_blocks, '[]'::jsonb)) item
  loop
    if v_item.attachment_id is not null then
      perform app.assert_report_attachment(v_report.workspace_id, v_item.attachment_id);
    end if;
    insert into public.weekly_report_blocks (
      workspace_id, report_id, position, type, content, attachment_id
    )
    values (v_report.workspace_id, p_report, v_position, v_item.type, v_item.content, v_item.attachment_id);
    v_position := v_position + 1;
  end loop;

  v_hash := app.report_content_hash(p_report);

  update public.weekly_reports
  set title = p_title,
      draft_version = draft_version + 1,
      draft_content_hash = v_hash,
      updated_by = auth.uid()
  where id = p_report;

  return jsonb_build_object(
    'report_id', p_report,
    'draft_version', v_report.draft_version + 1,
    'content_hash', v_hash,
    'has_unpublished_changes', v_hash is distinct from v_report.last_published_hash
  );
end;
$$;

create or replace function public.link_attachment(p_attachment uuid, p_entity_type attachment_entity, p_entity_id uuid, p_share boolean default false) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_attachment public.attachments;
  v_workspace uuid;
  v_share boolean;
begin
  select * into v_attachment from public.attachments where id = p_attachment;
  if v_attachment.id is null or v_attachment.deleted_at is not null or v_attachment.archived_at is not null then
    raise exception 'attachment_not_found|No hemos encontrado el archivo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_attachment.workspace_id);

  if p_entity_type = 'PAYMENT' then
    select workspace_id into v_workspace from public.payments where id = p_entity_id;
  elsif p_entity_type = 'FINANCE_TRANSACTION' then
    select workspace_id into v_workspace from public.finance_transactions where id = p_entity_id;
  else
    raise exception 'unsupported_entity|Usa el editor del informe para sus archivos.' using errcode = 'AP003';
  end if;

  if v_workspace is null or v_workspace <> v_attachment.workspace_id then
    raise exception 'entity_not_found|No hemos encontrado el destino del archivo.' using errcode = 'AP002';
  end if;

  v_share := p_entity_type = 'PAYMENT' and coalesce(p_share, false);

  insert into public.attachment_links (workspace_id, attachment_id, entity_type, entity_id, shared_with_client)
  values (v_workspace, p_attachment, p_entity_type, p_entity_id, v_share)
  on conflict (attachment_id, entity_type, entity_id) do update
    set shared_with_client = public.attachment_links.shared_with_client or excluded.shared_with_client;

  if v_share then
    perform app.log_audit(v_workspace, 'attachment.shared', 'attachment', p_attachment,
      'Comprobante compartido con el cliente', jsonb_build_object('payment_id', p_entity_id));
  end if;

  perform app.log_audit(v_workspace, 'attachment.linked', 'attachment', p_attachment,
    'Archivo adjuntado', jsonb_build_object('entity_type', p_entity_type, 'entity_id', p_entity_id, 'shared', v_share));

  return jsonb_build_object('attachment_id', p_attachment, 'entity_type', p_entity_type, 'entity_id', p_entity_id);
end;
$$;

-- ── Versión ──────────────────────────────────────────────────────────────
create or replace function app.schema_version() returns text
    language sql immutable
    set search_path to ''
    as $$
  select 'v1.8-2026-09-25';
$$;
