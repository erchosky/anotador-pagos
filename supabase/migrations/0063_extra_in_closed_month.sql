-- 0063 · Un extra en un mes ya cerrado: un mensaje para el CLIENTE.
--
-- El extra voluntario se fecha el día del pago (BR-112) y un mes cerrado no
-- admite asientos nuevos. Si el titular ya cerró ese mes, el CLIENTE que
-- firmaba con extra recibía el error pensado para el titular («Reábrelo desde
-- Informes → Cierre…»). Ahora recibe `extra_month_closed`, que le dice que
-- puede firmar sin extra. No cambia ninguna regla de dinero: sigue sin
-- escribirse nada en un mes cerrado.

set check_function_bodies = off;

create or replace function app.confirm_request_core(p_request payment_confirmation_requests, p_signature_upload uuid, p_extra_minor bigint, p_scope text) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_signature public.storage_uploads;
  v_confirmation uuid;
  v_payment public.payments;
  v_max bigint;
  v_total bigint;
  v_transaction uuid;
  v_entry uuid;
  v_occurred_on date;
  v_statement text;
  v_version text;
begin
  if p_extra_minor < 0 then
    raise exception 'invalid_extra|El extra no puede ser negativo.' using errcode = 'AP003';
  end if;
  select coalesce(s.max_extra_minor, 50000) into v_max from public.app_settings s where s.workspace_id = p_request.workspace_id;
  if p_extra_minor > coalesce(v_max, 50000) then
    raise exception 'extra_too_large|El extra supera el máximo permitido (%s €).', replace(to_char(coalesce(v_max, 50000) / 100.0, 'FM999999990.00'), '.', ',')
      using errcode = 'AP003';
  end if;

  select * into v_payment from public.payments where id = p_request.payment_id for update;

  v_signature := app.consume_upload_ticket(p_signature_upload, 'SIGNATURE', p_request.workspace_id, p_scope);

  v_total := p_request.payment_amount_minor + p_extra_minor;
  v_statement := p_request.statement_text || app.extra_clause(p_extra_minor, v_total);
  v_version := p_request.statement_version || case when p_extra_minor > 0 then '+extra' else '' end;

  if p_extra_minor > 0 then
    -- The extra is money the CLIENT declares with the signature: it becomes
    -- part of the payment (never of its allocations) and enters the ledger
    -- through its own source, dated the day of the payment it tops up.
    if v_payment.extra_minor <> 0 then
      raise exception 'extra_already_set|Este pago ya tiene un extra.' using errcode = 'AP004';
    end if;
    v_occurred_on := (v_payment.paid_at at time zone (select timezone from public.workspaces where id = v_payment.workspace_id))::date;
    -- The extra is dated the day of the payment (BR-112) and a closed month
    -- takes nothing new. `assert_month_open` would tell the CLIENT to reopen
    -- the month themselves; this says what they can do instead (0063).
    if exists (
      select 1 from public.monthly_closures mc
      where mc.workspace_id = v_payment.workspace_id and mc.status = 'CLOSED'
        and mc.month = date_trunc('month', v_occurred_on::timestamp)::date
    ) then
      raise exception 'extra_month_closed|Las cuentas de % ya están cerradas y el extra no se puede añadir a este pago. Puedes firmar sin extra.',
        app.month_label(date_trunc('month', v_occurred_on::timestamp)::date)
        using errcode = 'AP004';
    end if;

    update public.payments set extra_minor = p_extra_minor where id = v_payment.id;

    insert into public.finance_transactions (
      workspace_id, type, occurred_on, occurred_at, description,
      source_id, gross_amount_minor, fee_amount_minor, net_amount_minor,
      payment_id, mirror_part, created_by
    )
    values (
      v_payment.workspace_id, 'INCOME', v_occurred_on, v_payment.paid_at, 'Extra voluntario del cliente',
      app.extra_source(v_payment.workspace_id), p_extra_minor, 0, p_extra_minor,
      v_payment.id, 'EXTRA', auth.uid()
    )
    returning id into v_transaction;
    v_entry := app.add_entry(v_transaction, v_payment.destination_account_id, p_extra_minor, v_occurred_on);
    perform app.create_lot(v_entry, app.extra_source(v_payment.workspace_id), v_occurred_on, p_extra_minor);
  end if;

  insert into public.payment_confirmations (
    workspace_id, request_id, payment_id, client_user_id,
    statement_version, statement_text,
    signature_storage_path, signature_mime_type, signature_size_bytes, signature_sha256,
    base_amount_minor, extra_minor
  )
  values (
    p_request.workspace_id, p_request.id, p_request.payment_id, auth.uid(),
    v_version, v_statement,
    v_signature.storage_path, v_signature.mime_type, v_signature.size_bytes, v_signature.sha256,
    p_request.payment_amount_minor, p_extra_minor
  )
  returning id into v_confirmation;

  perform app.log_audit(
    p_request.workspace_id, 'payment_confirmation.confirmed', 'payment_confirmation', v_confirmation,
    format('Pago confirmado por el cliente: %s €%s',
           replace(to_char(p_request.payment_amount_minor / 100.0, 'FM999999990.00'), '.', ','),
           case when p_extra_minor > 0 then format(' + extra de %s €', replace(to_char(p_extra_minor / 100.0, 'FM999999990.00'), '.', ',')) else '' end),
    jsonb_build_object('request_id', p_request.id, 'payment_id', p_request.payment_id,
                       'base_amount_minor', p_request.payment_amount_minor, 'extra_minor', p_extra_minor, 'total_minor', v_total)
  );
  if p_extra_minor > 0 then
    perform app.log_audit(
      p_request.workspace_id, 'payment.extra_added', 'payment', p_request.payment_id,
      format('Extra de %s € añadido por el cliente al firmar', replace(to_char(p_extra_minor / 100.0, 'FM999999990.00'), '.', ',')),
      jsonb_build_object('confirmation_id', v_confirmation, 'extra_minor', p_extra_minor, 'transaction_id', v_transaction)
    );
  end if;

  insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
  select p_request.workspace_id, m.user_id, 'PAYMENT_CONFIRMED', auth.uid(),
         'payment_confirmation', v_confirmation,
         jsonb_build_object('amount_minor', v_total, 'extra_minor', p_extra_minor),
         '/pagos/' || p_request.payment_id::text
  from public.memberships m
  where m.workspace_id = p_request.workspace_id and m.role = 'OWNER' and m.status = 'ACTIVE';

  return v_confirmation;
end;
$$;

create or replace function app.schema_version() returns text
    language sql immutable
    set search_path to ''
    as $$
  select 'v1.10-2026-09-26';
$$;
