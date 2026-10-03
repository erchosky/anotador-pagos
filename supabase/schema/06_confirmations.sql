-- 06_confirmations
-- Payment confirmations: a frozen statement the CLIENT signs. Evidence only:
-- nothing here allocates money, and a request dies with the money it
-- describes (refund, new split, void). The one exception is the voluntary
-- extra (0054): declared with the signature, it is booked in the same
-- transaction, on the payment and in the ledger, never against the debt.

set check_function_bodies = off;

create function app.can_read_confirmation_request(p_request uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.payment_confirmation_requests r
    where r.id = p_request
      and (app.is_owner(r.workspace_id) or r.client_user_id = auth.uid())
  );
$$;



create function app.close_expired_confirmation_requests(p_payment uuid) returns integer
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_closed integer;
begin
  with expired as (
    update public.payment_confirmation_requests r
       set revoked_at = now(),
           revoked_by = coalesce(auth.uid(), r.created_by),
           revoke_reason = 'Caducada sin respuesta'
     where r.payment_id = p_payment
       and r.revoked_at is null
       and r.expires_at < now()
       and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id)
    returning r.id, r.workspace_id
  )
  select count(*) into v_closed from expired;

  return v_closed;
end;
$$;



create function app.confirmation_matches_allocations(p_request uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  with lines as (
    select l.billing_period_id, l.allocated_amount_minor as amount
    from public.payment_confirmation_request_lines l
    where l.request_id = p_request
  ),
  live as (
    select pa.billing_period_id,
           sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) as amount
    from public.payment_allocations pa
    join public.payment_confirmation_requests r on r.payment_id = pa.payment_id
    where r.id = p_request
    group by pa.billing_period_id
    having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) <> 0
  )
  select not exists (
    select 1 from lines l full join live v on v.billing_period_id = l.billing_period_id
    where l.amount is distinct from v.amount
  );
$$;



create function app.confirmation_payment_changed(p_request uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select case
    when r.id is null then true
    when p.id is null then true
    when p.status <> 'RECORDED' then true
    when p.amount_minor is distinct from r.payment_amount_minor then true
    when p.paid_at is distinct from r.payment_paid_at then true
    when app.payment_refunded(p.id) is distinct from r.payment_refunded_minor then true
    -- Before the signature the payment carries no extra; after it, exactly the signed one.
    when p.extra_minor is distinct from coalesce(c.extra_minor, 0) then true
    when not app.confirmation_matches_allocations(r.id) then true
    else false
  end
  from public.payment_confirmation_requests r
  left join public.payments p on p.id = r.payment_id
  left join public.payment_confirmations c on c.request_id = r.id
  where r.id = p_request;
$$;



create function app.confirmation_statement_v2(p_method_code text, p_method_name text, p_amount_minor bigint, p_paid_at timestamp with time zone, p_owner_name text, p_weeks text) returns table(version text, body text)
    language sql stable
    set search_path to ''
    as $$
  select
    'v2'::text,
    (
      case p_method_code
        when 'CASH' then
          format('Confirmo que he entregado a %s %s € en efectivo el %s',
                 coalesce(p_owner_name, 'la otra parte'),
                 replace(to_char(p_amount_minor / 100.0, 'FM999999990.00'), '.', ','),
                 to_char(p_paid_at at time zone 'Europe/Madrid', 'DD/MM/YYYY'))
        when 'PAYPAL' then
          format('Confirmo que he realizado a %s un pago de %s € mediante PayPal el %s',
                 coalesce(p_owner_name, 'la otra parte'),
                 replace(to_char(p_amount_minor / 100.0, 'FM999999990.00'), '.', ','),
                 to_char(p_paid_at at time zone 'Europe/Madrid', 'DD/MM/YYYY'))
        when 'BANK_TRANSFER' then
          format('Confirmo que he realizado a %s una transferencia de %s € el %s',
                 coalesce(p_owner_name, 'la otra parte'),
                 replace(to_char(p_amount_minor / 100.0, 'FM999999990.00'), '.', ','),
                 to_char(p_paid_at at time zone 'Europe/Madrid', 'DD/MM/YYYY'))
        else
          format('Confirmo que he realizado a %s un pago de %s € mediante %s el %s',
                 coalesce(p_owner_name, 'la otra parte'),
                 replace(to_char(p_amount_minor / 100.0, 'FM999999990.00'), '.', ','),
                 coalesce(p_method_name, 'otro método'),
                 to_char(p_paid_at at time zone 'Europe/Madrid', 'DD/MM/YYYY'))
      end
      || case when p_weeks is null or p_weeks = '' then '' else format(', correspondiente a %s', p_weeks) end
      || ', y que los datos de este pago son correctos.'
    )::text;
$$;

create function app.confirmation_statement_v3(p_method_code text, p_method_name text, p_amount_minor bigint, p_paid_at timestamp with time zone, p_owner_name text, p_weeks text) returns table(version text, body text)
    language sql stable
    set search_path to ''
    as $$
  select 'v3'::text, s.body
  from app.confirmation_statement_v2(p_method_code, p_method_name, p_amount_minor, p_paid_at, p_owner_name, p_weeks) s;
$$;

create function app.extra_clause(p_extra_minor bigint, p_total_minor bigint) returns text
    language sql immutable
    set search_path to ''
    as $$
  select case when p_extra_minor > 0 then
    format(' Además, añado voluntariamente un extra de %s €, con lo que el total entregado es de %s €.',
           replace(to_char(p_extra_minor / 100.0, 'FM999999990.00'), '.', ','),
           replace(to_char(p_total_minor / 100.0, 'FM999999990.00'), '.', ','))
  else '' end;
$$;



create function app.confirmation_status(p_revoked_at timestamp with time zone, p_confirmed_at timestamp with time zone, p_expires_at timestamp with time zone) returns confirmation_status
    language sql stable
    set search_path to ''
    as $$
  select case
    -- Answered beats everything: a confirmation that landed stays landed even
    -- if the link would have expired a minute later.
    when p_confirmed_at is not null then 'CONFIRMED'
    when p_revoked_at is not null then 'REVOKED'
    when p_expires_at < now() then 'EXPIRED'
    else 'PENDING'
  end::public.confirmation_status;
$$;



create function app.describe_weeks(p_request_lines jsonb) returns text
    language sql immutable
    set search_path to ''
    as $$
  select case
    when jsonb_array_length(p_request_lines) = 0 then null
    when jsonb_array_length(p_request_lines) = 1 then
      format('la cuota del %s al %s',
             to_char((p_request_lines -> 0 ->> 'starts_on')::date, 'DD/MM'),
             to_char((p_request_lines -> 0 ->> 'ends_on')::date, 'DD/MM/YYYY'))
    else
      format('las %s cuotas comprendidas entre el %s y el %s',
             jsonb_array_length(p_request_lines),
             to_char((p_request_lines -> 0 ->> 'starts_on')::date, 'DD/MM'),
             to_char((p_request_lines -> (jsonb_array_length(p_request_lines) - 1) ->> 'ends_on')::date, 'DD/MM/YYYY'))
  end;
$$;



create function app.guard_confirmation_immutability() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  raise exception 'confirmation_immutable|Una confirmación no se puede modificar ni borrar.'
    using errcode = 'AP007';
end;
$$;



create function app.guard_request_snapshot() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  if new.payment_id is distinct from old.payment_id
     or new.client_user_id is distinct from old.client_user_id
     or new.token_hash is distinct from old.token_hash
     or new.statement_version is distinct from old.statement_version
     or new.statement_text is distinct from old.statement_text
     or new.payment_amount_minor is distinct from old.payment_amount_minor
     or new.payment_method_display is distinct from old.payment_method_display
     or new.payment_paid_at is distinct from old.payment_paid_at
     or new.expires_at is distinct from old.expires_at
  then
    raise exception 'confirmation_immutable|Los datos de una solicitud no se pueden cambiar. Revócala y crea otra.'
      using errcode = 'AP007';
  end if;

  return new;
end;
$$;



create function public.confirm_payment_for_payment(p_payment uuid, p_signature_upload uuid, p_extra_minor bigint default 0) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_request public.payment_confirmation_requests;
  v_confirmation uuid;
begin
  select * into v_request
  from public.payment_confirmation_requests r
  where r.payment_id = p_payment and r.revoked_at is null
  order by r.created_at desc
  limit 1
  for update;

  if v_request.id is null then
    raise exception 'request_not_found|Este pago no tiene ninguna confirmación pendiente.' using errcode = 'AP002';
  end if;
  if auth.uid() is null or auth.uid() <> v_request.client_user_id then
    raise exception 'not_your_confirmation|Solo la persona a la que se pidió puede confirmar este pago.'
      using errcode = 'AP001';
  end if;
  if not app.is_client(v_request.workspace_id) then
    raise exception 'not_your_confirmation|Solo la persona a la que se pidió puede confirmar este pago.'
      using errcode = 'AP001';
  end if;
  if exists (select 1 from public.payment_confirmations where request_id = v_request.id) then
    raise exception 'already_confirmed|Este pago ya estaba confirmado.' using errcode = 'AP004';
  end if;
  if v_request.expires_at < now() then
    raise exception 'request_expired|Esta solicitud ha caducado. Pide una nueva.' using errcode = 'AP004';
  end if;
  if not exists (select 1 from public.payments p where p.id = v_request.payment_id and p.status = 'RECORDED') then
    raise exception 'payment_voided|Este pago ha sido anulado y ya no se puede confirmar.' using errcode = 'AP004';
  end if;
  if app.confirmation_payment_changed(v_request.id) then
    raise exception 'payment_changed|Este pago ha cambiado desde que se creó esta solicitud. Necesitas una nueva solicitud de confirmación.'
      using errcode = 'AP004';
  end if;

  v_confirmation := app.confirm_request_core(v_request, p_signature_upload, coalesce(p_extra_minor, 0), 'confirm_payment_for_payment');

  return jsonb_build_object('confirmation_id', v_confirmation, 'payment_id', v_request.payment_id);
end;
$$;



create function public.confirm_payment_request(p_token text, p_signature_upload uuid, p_extra_minor bigint default 0) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_request public.payment_confirmation_requests;
  v_confirmation uuid;
begin
  select * into v_request
  from public.payment_confirmation_requests
  where token_hash = sha256(convert_to(coalesce(p_token, ''), 'UTF8'))
  for update;

  if v_request.id is null then
    raise exception 'request_not_found|Este enlace de confirmación no es válido.' using errcode = 'AP002';
  end if;
  if auth.uid() is null or auth.uid() <> v_request.client_user_id then
    raise exception 'not_your_confirmation|Solo la persona a la que se envió este enlace puede confirmarlo.'
      using errcode = 'AP001';
  end if;
  if not app.is_client(v_request.workspace_id) then
    raise exception 'not_your_confirmation|Solo la persona a la que se envió este enlace puede confirmarlo.'
      using errcode = 'AP001';
  end if;
  if exists (select 1 from public.payment_confirmations where request_id = v_request.id) then
    raise exception 'already_confirmed|Este pago ya estaba confirmado.' using errcode = 'AP004';
  end if;
  if v_request.revoked_at is not null then
    raise exception 'request_revoked|Esta solicitud ya no está activa.' using errcode = 'AP004';
  end if;
  if v_request.expires_at < now() then
    raise exception 'request_expired|Este enlace ha caducado. Pide uno nuevo.' using errcode = 'AP004';
  end if;
  if not exists (select 1 from public.payments p where p.id = v_request.payment_id and p.status = 'RECORDED') then
    raise exception 'payment_voided|Este pago ha sido anulado y ya no se puede confirmar.' using errcode = 'AP004';
  end if;
  if app.confirmation_payment_changed(v_request.id) then
    raise exception 'payment_changed|Este pago ha cambiado desde que se creó esta solicitud. Necesitas una nueva solicitud de confirmación.'
      using errcode = 'AP004';
  end if;

  v_confirmation := app.confirm_request_core(v_request, p_signature_upload, coalesce(p_extra_minor, 0), 'confirm_payment_request');

  return jsonb_build_object(
    'confirmation_id', v_confirmation,
    'request_id', v_request.id,
    'payment_id', v_request.payment_id
  );
end;
$$;



create function public.confirmation_request_by_token(p_token text) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_request public.payment_confirmation_requests;
  v_confirmation public.payment_confirmations;
  v_lines jsonb;
  v_payment public.payments;
begin
  if length(coalesce(p_token, '')) < 32 then
    return jsonb_build_object('found', false);
  end if;

  select * into v_request
  from public.payment_confirmation_requests
  where token_hash = sha256(convert_to(p_token, 'UTF8'));

  if v_request.id is null or not app.can_read_confirmation_request(v_request.id) then
    return jsonb_build_object('found', false);
  end if;

  select * into v_confirmation from public.payment_confirmations where request_id = v_request.id;
  select * into v_payment from public.payments where id = v_request.payment_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'billing_period_id', l.billing_period_id,
           'starts_on', l.period_starts_on,
           'ends_on', l.period_ends_on,
           'period_amount_due_minor', l.period_amount_due_minor,
           'allocated_amount_minor', l.allocated_amount_minor
         ) order by l.position), '[]'::jsonb)
    into v_lines
  from public.payment_confirmation_request_lines l
  where l.request_id = v_request.id;

  return jsonb_build_object(
    'found', true,
    'request_id', v_request.id,
    'payment_id', v_request.payment_id,
    'status', app.confirmation_status(v_request.revoked_at, v_confirmation.confirmed_at, v_request.expires_at),
    'statement_version', coalesce(v_confirmation.statement_version, v_request.statement_version),
    'statement_text', coalesce(v_confirmation.statement_text, v_request.statement_text),
    'payment_amount_minor', v_request.payment_amount_minor,
    'payment_method_display', v_request.payment_method_display,
    'payment_paid_at', v_request.payment_paid_at,
    'expires_at', v_request.expires_at,
    'lines', v_lines,
    'confirmed_at', v_confirmation.confirmed_at,
    'extra_minor', coalesce(v_confirmation.extra_minor, 0),
    'total_minor', coalesce(v_confirmation.total_minor, v_request.payment_amount_minor),
    'max_extra_minor', (select s.max_extra_minor from public.app_settings s where s.workspace_id = v_request.workspace_id),
    'can_confirm', (auth.uid() = v_request.client_user_id and app.is_client(v_request.workspace_id)
                    and v_payment.status = 'RECORDED'
                    and not app.confirmation_payment_changed(v_request.id)),
    'is_owner_view', app.is_owner(v_request.workspace_id),
    'payment_changed_since', app.confirmation_payment_changed(v_request.id)
  );
end;
$$;



create function public.confirmation_request_for_payment(p_payment uuid) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_request public.payment_confirmation_requests;
  v_confirmation public.payment_confirmations;
  v_lines jsonb;
  v_payment public.payments;
begin
  select * into v_request
  from public.payment_confirmation_requests r
  where r.payment_id = p_payment
    and r.revoked_at is null
    and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id)
  order by r.created_at desc
  limit 1;

  if v_request.id is null then
    select * into v_request
    from public.payment_confirmation_requests r
    where r.payment_id = p_payment
    order by r.created_at desc
    limit 1;
  end if;

  if v_request.id is null or not app.can_read_confirmation_request(v_request.id) then
    return jsonb_build_object('found', false);
  end if;

  select * into v_confirmation from public.payment_confirmations where request_id = v_request.id;
  select * into v_payment from public.payments where id = v_request.payment_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'billing_period_id', l.billing_period_id,
           'starts_on', l.period_starts_on,
           'ends_on', l.period_ends_on,
           'period_amount_due_minor', l.period_amount_due_minor,
           'allocated_amount_minor', l.allocated_amount_minor
         ) order by l.position), '[]'::jsonb)
    into v_lines
  from public.payment_confirmation_request_lines l
  where l.request_id = v_request.id;

  return jsonb_build_object(
    'found', true,
    'request_id', v_request.id,
    'payment_id', v_request.payment_id,
    'status', app.confirmation_status(v_request.revoked_at, v_confirmation.confirmed_at, v_request.expires_at),
    'statement_version', coalesce(v_confirmation.statement_version, v_request.statement_version),
    'statement_text', coalesce(v_confirmation.statement_text, v_request.statement_text),
    'payment_amount_minor', v_request.payment_amount_minor,
    'payment_method_display', v_request.payment_method_display,
    'payment_paid_at', v_request.payment_paid_at,
    'expires_at', v_request.expires_at,
    'lines', v_lines,
    'confirmed_at', v_confirmation.confirmed_at,
    'extra_minor', coalesce(v_confirmation.extra_minor, 0),
    'total_minor', coalesce(v_confirmation.total_minor, v_request.payment_amount_minor),
    'max_extra_minor', (select s.max_extra_minor from public.app_settings s where s.workspace_id = v_request.workspace_id),
    'can_confirm', (auth.uid() = v_request.client_user_id and app.is_client(v_request.workspace_id)
                    and v_payment.status = 'RECORDED'
                    and not app.confirmation_payment_changed(v_request.id)),
    'is_owner_view', app.is_owner(v_request.workspace_id),
    'payment_changed_since', app.confirmation_payment_changed(v_request.id)
  );
end;
$$;



create function public.payment_confirmation_state(p_payment uuid) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_request public.payment_confirmation_requests;
  v_confirmation public.payment_confirmations;
  v_client text;
begin
  select * into v_request
  from public.payment_confirmation_requests
  where payment_id = p_payment
  order by created_at desc
  limit 1;

  if v_request.id is null or not app.can_read_confirmation_request(v_request.id) then
    return jsonb_build_object('exists', false);
  end if;

  select * into v_confirmation from public.payment_confirmations where request_id = v_request.id;
  select display_name into v_client from public.profiles where id = v_request.client_user_id;

  return jsonb_build_object(
    'exists', true,
    'request_id', v_request.id,
    'status', app.confirmation_status(v_request.revoked_at, v_confirmation.confirmed_at, v_request.expires_at),
    'expires_at', v_request.expires_at,
    'confirmed_at', v_confirmation.confirmed_at,
    'confirmation_id', v_confirmation.id,
    'client_name', v_client,
    'revoke_reason', v_request.revoke_reason,
    'matches_allocations', app.confirmation_matches_allocations(v_request.id),
    'payment_changed_since', app.confirmation_payment_changed(v_request.id),
    'client_viewed_at', v_request.client_viewed_at,
    'created_at', v_request.created_at,
    'base_amount_minor', v_confirmation.base_amount_minor,
    'extra_minor', v_confirmation.extra_minor,
    'total_minor', v_confirmation.total_minor
  );
end;
$$;



create function public.pending_confirmations_for_client() returns jsonb
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'request_id', r.id,
    'amount_minor', (
      select coalesce(sum(l.allocated_amount_minor), 0)
      from public.payment_confirmation_request_lines l where l.request_id = r.id
    ),
    'weeks', (
      select count(*) from public.payment_confirmation_request_lines l where l.request_id = r.id
    ),
    'expires_at', r.expires_at
  ) order by r.created_at), '[]'::jsonb)
  from public.payment_confirmation_requests r
  where r.client_user_id = auth.uid()
    and r.revoked_at is null
    and r.expires_at >= now()
    and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id);
$$;



create function public.request_new_confirmation_link(p_token text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_request public.payment_confirmation_requests;
  v_inserted integer;
begin
  select * into v_request
  from public.payment_confirmation_requests
  where token_hash = sha256(convert_to(coalesce(p_token, ''), 'UTF8'));

  if v_request.id is null or auth.uid() is null or auth.uid() <> v_request.client_user_id or not app.is_client(v_request.workspace_id) then
    raise exception 'request_not_found|Este enlace de confirmación no es válido.' using errcode = 'AP002';
  end if;
  if v_request.revoked_at is not null or v_request.expires_at >= now() then
    raise exception 'request_not_expired|Este enlace todavía no ha caducado.' using errcode = 'AP004';
  end if;
  if exists (select 1 from public.payment_confirmations where request_id = v_request.id) then
    raise exception 'already_confirmed|Este pago ya estaba confirmado.' using errcode = 'AP004';
  end if;

  insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link, dedupe_key)
  select v_request.workspace_id, m.user_id, 'CONFIRMATION_LINK_REQUESTED', auth.uid(),
         'payment_confirmation_request', v_request.id,
         jsonb_build_object('payment_id', v_request.payment_id, 'amount_minor', v_request.payment_amount_minor),
         '/pagos/' || v_request.payment_id::text,
         'CONFIRMATION_LINK_REQUESTED:' || v_request.id::text
  from public.memberships m
  where m.workspace_id = v_request.workspace_id and m.role = 'OWNER' and m.status = 'ACTIVE'
  on conflict (workspace_id, user_id, dedupe_key) where dedupe_key is not null do nothing;
  get diagnostics v_inserted = row_count;

  perform app.log_audit(v_request.workspace_id, 'payment_confirmation.link_requested', 'payment_confirmation_request', v_request.id,
    'El cliente pide un enlace de confirmación nuevo', jsonb_build_object('payment_id', v_request.payment_id));

  return jsonb_build_object('request_id', v_request.id, 'notified', v_inserted > 0);
end;
$$;



create function public.request_payment_confirmation(p_payment uuid, p_period_ids uuid[] default NULL::uuid[], p_token text default NULL::text, p_expires_in_days integer default 14) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_payment public.payments;
  v_agreement public.agreements;
  v_method_code text;
  v_method_name text;
  v_owner_name text;
  v_statement record;
  v_request uuid;
  v_lines jsonb;
  v_line jsonb;
  v_position integer := 0;
  v_total bigint := 0;
begin
  select * into v_payment from public.payments where id = p_payment for update;
  if v_payment.id is null then
    raise exception 'payment_not_found|No hemos encontrado el pago.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_payment.workspace_id);

  if length(coalesce(p_token, '')) < 32 then
    raise exception 'weak_token|El enlace de confirmación no es válido.' using errcode = 'AP003';
  end if;
  if v_payment.status <> 'RECORDED' then
    raise exception 'payment_voided|Este pago está anulado.' using errcode = 'AP004';
  end if;
  if v_payment.kind <> 'PAYMENT' then
    raise exception 'not_a_payment|Solo se puede confirmar un pago, no un reembolso.' using errcode = 'AP003';
  end if;

  select * into v_agreement from public.agreements where id = v_payment.agreement_id;
  if v_agreement.client_user_id is null then
    raise exception 'no_client|Todavía no hay ningún cliente en el acuerdo.' using errcode = 'AP004';
  end if;

  perform app.close_expired_confirmation_requests(p_payment);

  if exists (
    select 1 from public.payment_confirmation_requests r
    where r.payment_id = p_payment and r.revoked_at is null
  ) then
    raise exception 'request_already_open|Este pago ya tiene una solicitud activa. Revócala para crear otra.'
      using errcode = 'AP004';
  end if;

  select pm.code, pm.name into v_method_code, v_method_name
  from public.payment_methods pm where pm.id = v_payment.payment_method_id;

  select p.display_name into v_owner_name
  from public.memberships m
  join public.profiles p on p.id = m.user_id
  where m.workspace_id = v_payment.workspace_id and m.role = 'OWNER' and m.status = 'ACTIVE'
  limit 1;

  select coalesce(jsonb_agg(line order by line ->> 'starts_on'), '[]'::jsonb)
    into v_lines
  from (
    select jsonb_build_object(
             'billing_period_id', bp.id,
             'starts_on', bp.starts_on,
             'ends_on', bp.ends_on,
             'amount_due_minor', bp.amount_due_minor,
             'allocated_minor',
               sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end)
           ) as line
    from public.payment_allocations pa
    join public.billing_periods bp on bp.id = pa.billing_period_id
    where pa.payment_id = p_payment
      and (p_period_ids is null or bp.id = any(p_period_ids))
    group by bp.id, bp.starts_on, bp.ends_on, bp.amount_due_minor
    having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) > 0
  ) lines;

  if jsonb_array_length(v_lines) = 0 then
    raise exception 'nothing_to_confirm|Este pago no está aplicado a ninguna cuota todavía.'
      using errcode = 'AP004';
  end if;

  select * into v_statement from app.confirmation_statement_v3(
    v_method_code, v_method_name, v_payment.amount_minor, v_payment.paid_at,
    v_owner_name, app.describe_weeks(v_lines)
  );

  insert into public.payment_confirmation_requests (
    workspace_id, payment_id, agreement_id, client_user_id, token_hash,
    statement_version, statement_text,
    payment_amount_minor, currency, payment_method_display, payment_paid_at,
    payment_refunded_minor,
    expires_at, created_by
  )
  values (
    v_payment.workspace_id, p_payment, v_payment.agreement_id, v_agreement.client_user_id,
    sha256(convert_to(p_token, 'UTF8')),
    v_statement.version, v_statement.body,
    v_payment.amount_minor, v_payment.currency, v_method_name, v_payment.paid_at,
    app.payment_refunded(p_payment),
    now() + (p_expires_in_days || ' days')::interval, auth.uid()
  )
  returning id into v_request;

  for v_line in select jsonb_array_elements(v_lines) loop
    insert into public.payment_confirmation_request_lines (
      workspace_id, request_id, billing_period_id, period_starts_on, period_ends_on,
      period_amount_due_minor, allocated_amount_minor, position
    )
    values (
      v_payment.workspace_id, v_request,
      (v_line ->> 'billing_period_id')::uuid,
      (v_line ->> 'starts_on')::date,
      (v_line ->> 'ends_on')::date,
      (v_line ->> 'amount_due_minor')::bigint,
      (v_line ->> 'allocated_minor')::bigint,
      v_position
    );
    v_position := v_position + 1;
    v_total := v_total + (v_line ->> 'allocated_minor')::bigint;
  end loop;

  perform app.log_audit(
    v_payment.workspace_id, 'payment_confirmation.requested', 'payment_confirmation_request', v_request,
    format('Confirmación solicitada por %s €',
           replace(to_char(v_total / 100.0, 'FM999999990.00'), '.', ',')),
    jsonb_build_object('payment_id', p_payment, 'weeks', v_position, 'allocated_minor', v_total)
  );

  insert into public.notifications (
    workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link
  )
  values (
    v_payment.workspace_id, v_agreement.client_user_id, 'PAYMENT_CONFIRMATION_REQUESTED', auth.uid(),
    'payment_confirmation_request', v_request,
    jsonb_build_object('amount_minor', v_total, 'weeks', v_position),
    '/cliente/pagos/' || p_payment::text
  );

  return jsonb_build_object('request_id', v_request, 'weeks', v_position, 'allocated_minor', v_total);
end;
$$;



create function public.revoke_payment_confirmation(p_request uuid, p_reason text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_request public.payment_confirmation_requests;
  v_was_confirmed boolean;
begin
  select * into v_request from public.payment_confirmation_requests where id = p_request for update;
  if v_request.id is null then
    raise exception 'request_not_found|No hemos encontrado la solicitud.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_request.workspace_id);

  if v_request.revoked_at is not null then
    raise exception 'already_revoked|Esta solicitud ya estaba revocada.' using errcode = 'AP004';
  end if;

  v_was_confirmed := exists (select 1 from public.payment_confirmations where request_id = p_request);

  update public.payment_confirmation_requests
  set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = p_reason
  where id = p_request;

  perform app.log_audit(
    v_request.workspace_id, 'payment_confirmation.revoked', 'payment_confirmation_request', p_request,
    case when v_was_confirmed
      then 'Confirmación firmada retirada; se conserva en el histórico'
      else 'Solicitud de confirmación revocada'
    end,
    jsonb_build_object('reason', p_reason, 'was_confirmed', v_was_confirmed)
  );

  -- The CLIENT signed something that no longer stands; saying so is the point.
  if v_was_confirmed then
    insert into public.notifications (
      workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link
    )
    values (
      v_request.workspace_id, v_request.client_user_id, 'PAYMENT_CONFIRMATION_REVOKED', auth.uid(),
      'payment_confirmation_request', p_request,
      jsonb_build_object('superseded', true),
      '/cliente/pagos/' || v_request.payment_id::text
    );
  end if;

  return jsonb_build_object('request_id', p_request, 'status', 'REVOKED', 'was_confirmed', v_was_confirmed);
end;
$$;

create table public.payment_confirmation_requests (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    payment_id uuid not null,
    agreement_id uuid not null,
    client_user_id uuid not null,
    token_hash bytea not null,
    statement_version text not null,
    statement_text text not null,
    payment_amount_minor public.money_minor not null,
    currency public.currency_code default 'EUR' not null,
    payment_method_display text,
    payment_paid_at timestamp with time zone not null,
    expires_at timestamp with time zone not null,
    revoked_at timestamp with time zone,
    revoked_by uuid,
    revoke_reason text,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    client_viewed_at timestamp with time zone,
    payment_refunded_minor public.money_minor default 0 not null,
    constraint payment_confirmation_requests_payment_amount_minor_check check (((payment_amount_minor)::bigint > 0)),
    constraint payment_confirmation_requests_revoke_reason_check check (((revoke_reason is null) or (length(revoke_reason) <= 500))),
    constraint payment_confirmation_requests_revoked_consistency check (((revoked_at is null) = (revoked_by is null)))
);

comment on column public.payment_confirmation_requests.payment_refunded_minor is 'Σ refunds of the payment when the request was created; a later refund makes the snapshot stale.';

create function app.confirm_request_core(p_request payment_confirmation_requests, p_signature_upload uuid, p_extra_minor bigint, p_scope text) returns uuid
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

create table public.payment_confirmations (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    request_id uuid not null,
    payment_id uuid not null,
    client_user_id uuid not null,
    confirmed_at timestamp with time zone default now() not null,
    statement_version text not null,
    statement_text text not null,
    signature_storage_path text not null,
    signature_mime_type text not null,
    signature_size_bytes bigint not null,
    signature_sha256 bytea,
    base_amount_minor public.money_minor not null,
    extra_minor public.money_minor default 0 not null,
    total_minor bigint generated always as (((base_amount_minor)::bigint + (extra_minor)::bigint)) stored,
    constraint payment_confirmations_signature_size_bytes_check check ((signature_size_bytes > 0))
);

comment on column public.payment_confirmations.total_minor is 'base + extra, what the CLIENT signed for; derived, never edited.';

create table public.payment_confirmation_request_lines (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    request_id uuid not null,
    billing_period_id uuid not null,
    period_starts_on date not null,
    period_ends_on date not null,
    period_amount_due_minor public.money_minor not null,
    allocated_amount_minor public.money_minor not null,
    "position" integer not null,
    constraint payment_confirmation_request_lines_allocated_amount_minor_check check (((allocated_amount_minor)::bigint > 0)),
    constraint payment_confirmation_request_lines_position_check check (("position" >= 0))
);

alter table only public.payment_confirmation_request_lines
    add constraint payment_confirmation_request_lines_pkey primary key (id);

alter table only public.payment_confirmation_request_lines
    add constraint payment_confirmation_request_lines_unique unique (request_id, billing_period_id);

alter table only public.payment_confirmation_requests
    add constraint payment_confirmation_requests_pkey primary key (id);

alter table only public.payment_confirmation_requests
    add constraint payment_confirmation_requests_token_hash_key unique (token_hash);

alter table only public.payment_confirmations
    add constraint payment_confirmations_pkey primary key (id);

alter table only public.payment_confirmations
    add constraint payment_confirmations_request_id_key unique (request_id);

create index payment_confirmation_requests_revoked_by_fk on public.payment_confirmation_requests using btree (revoked_by);

create index payment_confirmation_requests_workspace_id_fk on public.payment_confirmation_requests using btree (workspace_id);

create index payment_confirmation_request_lines_workspace_id_fk on public.payment_confirmation_request_lines using btree (workspace_id);

create index payment_confirmations_client_user_id_fk on public.payment_confirmations using btree (client_user_id);

create index payment_confirmation_requests_created_by_fk on public.payment_confirmation_requests using btree (created_by);

create index payment_confirmations_workspace_id_fk on public.payment_confirmations using btree (workspace_id);

create index payment_confirmation_requests_agreement_id_fk on public.payment_confirmation_requests using btree (agreement_id);

create index payment_confirmation_request_lines_period on public.payment_confirmation_request_lines using btree (billing_period_id);

create index payment_confirmation_requests_client on public.payment_confirmation_requests using btree (client_user_id, created_at desc);

create unique index payment_confirmation_requests_one_open on public.payment_confirmation_requests using btree (payment_id) where (revoked_at is null);

create index payment_confirmation_requests_payment on public.payment_confirmation_requests using btree (payment_id, created_at desc);

create index payment_confirmations_payment on public.payment_confirmations using btree (payment_id);

create trigger payment_confirmation_request_lines_immutable before delete or update on public.payment_confirmation_request_lines for each row execute function app.guard_confirmation_immutability();

create trigger payment_confirmation_request_lines_operational_mode before insert or delete or update on public.payment_confirmation_request_lines for each statement execute function app.guard_operational_mode();

create trigger payment_confirmation_requests_operational_mode before insert or delete or update on public.payment_confirmation_requests for each statement execute function app.guard_operational_mode();

create trigger payment_confirmation_requests_snapshot before update on public.payment_confirmation_requests for each row execute function app.guard_request_snapshot();

create trigger payment_confirmations_immutable before delete or update on public.payment_confirmations for each row execute function app.guard_confirmation_immutability();

create trigger payment_confirmations_operational_mode before insert or delete or update on public.payment_confirmations for each statement execute function app.guard_operational_mode();

alter table only public.payment_confirmation_request_lines
    add constraint payment_confirmation_request_lines_billing_period_id_fkey foreign key (billing_period_id) references public.billing_periods(id) on delete restrict;

alter table only public.payment_confirmation_request_lines
    add constraint payment_confirmation_request_lines_request_id_fkey foreign key (request_id) references public.payment_confirmation_requests(id) on delete cascade;

alter table only public.payment_confirmation_request_lines
    add constraint payment_confirmation_request_lines_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.payment_confirmation_requests
    add constraint payment_confirmation_requests_agreement_id_fkey foreign key (agreement_id) references public.agreements(id) on delete restrict;

alter table only public.payment_confirmation_requests
    add constraint payment_confirmation_requests_client_user_id_fkey foreign key (client_user_id) references public.profiles(id) on delete restrict;

alter table only public.payment_confirmation_requests
    add constraint payment_confirmation_requests_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.payment_confirmation_requests
    add constraint payment_confirmation_requests_payment_id_fkey foreign key (payment_id) references public.payments(id) on delete restrict;

alter table only public.payment_confirmation_requests
    add constraint payment_confirmation_requests_revoked_by_fkey foreign key (revoked_by) references public.profiles(id) on delete restrict;

alter table only public.payment_confirmation_requests
    add constraint payment_confirmation_requests_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.payment_confirmations
    add constraint payment_confirmations_client_user_id_fkey foreign key (client_user_id) references public.profiles(id) on delete restrict;

alter table only public.payment_confirmations
    add constraint payment_confirmations_payment_id_fkey foreign key (payment_id) references public.payments(id) on delete restrict;

alter table only public.payment_confirmations
    add constraint payment_confirmations_request_id_fkey foreign key (request_id) references public.payment_confirmation_requests(id) on delete restrict;

alter table only public.payment_confirmations
    add constraint payment_confirmations_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;
