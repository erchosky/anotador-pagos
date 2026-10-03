-- 04_finance_ledger
-- The OWNER's ledger: accounts, sources, categories, double-entry
-- transactions, FIFO funding lots and monthly closures. Every write goes
-- through a function; constraint triggers keep the entries balanced and the
-- lots consistent.

set check_function_bodies = off;

create function app.add_entry(p_transaction uuid, p_account uuid, p_amount_minor bigint, p_occurred_on date) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
  v_id uuid;
begin
  select workspace_id into v_workspace from public.finance_transactions where id = p_transaction;

  insert into public.finance_entries (workspace_id, transaction_id, account_id, amount_minor, occurred_on)
  values (v_workspace, p_transaction, p_account, p_amount_minor, p_occurred_on)
  returning id into v_id;

  return v_id;
end;
$$;



create function app.assert_month_open(p_workspace uuid, p_on date) returns void
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_month date := date_trunc('month', p_on::timestamp)::date;
begin
  if exists (
    select 1 from public.monthly_closures
    where workspace_id = p_workspace and month = v_month and status = 'CLOSED'
  ) then
    raise exception 'month_closed|% está cerrado. Reábrelo desde Informes → Cierre si necesitas registrar algo en él.',
      app.month_label(v_month)
      using errcode = 'AP004';
  end if;
end;
$$;



create function app.assert_transaction_valid(p_transaction uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_type public.transaction_type;
  v_status public.transaction_status;
  v_net bigint;
  v_entry_count integer;
  v_entry_sum bigint;
  v_entry record;
begin
  select type, status, net_amount_minor
    into v_type, v_status, v_net
  from public.finance_transactions
  where id = p_transaction;

  if v_type is null then
    return;                                        -- deleted in this transaction
  end if;

  select count(*), coalesce(sum(amount_minor), 0)
    into v_entry_count, v_entry_sum
  from public.finance_entries
  where transaction_id = p_transaction;

  if v_entry_count = 0 then
    raise exception 'transaction_without_entries|El movimiento no tiene apuntes contables.'
      using errcode = 'AP007';
  end if;

  -- F-5: a transfer moves money between exactly two accounts and nets to zero.
  if v_type = 'TRANSFER' then
    if v_entry_count <> 2 or v_entry_sum <> 0 then
      raise exception 'invalid_transfer|Una transferencia debe tener dos apuntes que se compensen.'
        using errcode = 'AP007';
    end if;
  elsif v_type in ('INCOME', 'OPENING') then
    if v_entry_count <> 1 or v_entry_sum <> v_net then
      raise exception 'invalid_income|El ingreso no cuadra con su apunte contable.'
        using errcode = 'AP007';
    end if;
  elsif v_type = 'EXPENSE' then
    if v_entry_count <> 1 or v_entry_sum <> -v_net then
      raise exception 'invalid_expense|El gasto no cuadra con su apunte contable.'
        using errcode = 'AP007';
    end if;
  end if;

  -- F-6: every outflow is fully funded, and inflows are never "funded".
  if v_status = 'ACTIVE' then
    for v_entry in
      select id, amount_minor, account_id from public.finance_entries where transaction_id = p_transaction
    loop
      if v_entry.amount_minor < 0 then
        if app.entry_funded(v_entry.id) <> -v_entry.amount_minor then
          raise exception 'outflow_not_funded|La salida de dinero no está totalmente asignada a fuentes.'
            using errcode = 'AP007';
        end if;
      else
        if app.entry_funded(v_entry.id) <> 0 then
          raise exception 'inflow_cannot_consume|Una entrada de dinero no puede consumir fuentes.'
            using errcode = 'AP007';
        end if;
      end if;
    end loop;
  end if;
end;
$$;



create function app.check_entry_integrity() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  perform app.assert_transaction_valid(coalesce(new.transaction_id, old.transaction_id));
  return null;
end;
$$;



create function app.check_source_allocation() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_lot record;
  v_entry record;
  v_consumed bigint;
begin
  select l.* into v_lot from public.funding_lots l where l.id = coalesce(new.lot_id, old.lot_id);
  if v_lot.id is null then
    return null;
  end if;

  v_consumed := app.lot_consumed(v_lot.id);

  if v_consumed > v_lot.amount_minor then
    raise exception 'lot_overspent|No hay saldo suficiente en el origen de fondos seleccionado.'
      using errcode = 'AP006';
  end if;

  if v_consumed < 0 then
    raise exception 'lot_reversal_excess|La reversión supera lo consumido del origen de fondos.'
      using errcode = 'AP007';
  end if;

  if new.id is not null then
    select e.* into v_entry from public.finance_entries e where e.id = new.consumer_entry_id;
    if v_entry.account_id is distinct from v_lot.account_id then
      raise exception 'lot_account_mismatch|El origen de fondos pertenece a otra cuenta.'
        using errcode = 'AP007';
    end if;
  end if;

  perform app.assert_transaction_valid(coalesce(new.consumer_transaction_id, old.consumer_transaction_id));
  return null;
end;
$$;



create function app.check_transaction_integrity() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  perform app.assert_transaction_valid(coalesce(new.id, old.id));
  return null;
end;
$$;



create function app.client_work_source(p_workspace uuid) returns uuid
    language sql stable security definer
    set search_path to ''
    as $$
  select id from public.income_sources
  where workspace_id = p_workspace and code = 'CLIENT_WORK'
  limit 1;
$$;



create function app.consume_funds(p_entry uuid, p_amount_minor bigint, p_manual jsonb default NULL::jsonb) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_entry public.finance_entries;
  v_remaining bigint := p_amount_minor;
  v_lot record;
  v_take bigint;
  v_result jsonb := '[]'::jsonb;
  v_request record;
begin
  if p_amount_minor <= 0 then
    raise exception 'invalid_amount|El importe debe ser mayor que cero.' using errcode = 'AP003';
  end if;

  select * into v_entry from public.finance_entries where id = p_entry;
  if v_entry.id is null then
    raise exception 'entry_not_found|No hemos encontrado el apunte.' using errcode = 'AP002';
  end if;

  if p_manual is not null then
    -- Manual split: the OWNER chose how much comes from each source (§93).
    if (select coalesce(sum((item ->> 'amount_minor')::bigint), 0)
        from jsonb_array_elements(p_manual) item) <> p_amount_minor then
      raise exception 'funding_mismatch|El reparto por fuentes no suma el importe total.'
        using errcode = 'AP003';
    end if;

    for v_request in
      select (item ->> 'source_id')::uuid as source_id,
             (item ->> 'amount_minor')::bigint as amount_minor
      from jsonb_array_elements(p_manual) item
    loop
      v_remaining := v_request.amount_minor;

      for v_lot in
        select l.id, l.source_id, l.amount_minor - app.lot_consumed(l.id) as remaining
        from public.funding_lots l
        where l.account_id = v_entry.account_id
          and l.source_id = v_request.source_id
          and l.status = 'ACTIVE'
        order by l.lot_date, l.created_at
        for update
      loop
        exit when v_remaining <= 0;
        continue when v_lot.remaining <= 0;

        v_take := least(v_remaining, v_lot.remaining);

        insert into public.source_allocations (
          workspace_id, lot_id, consumer_entry_id, consumer_transaction_id, amount_minor
        )
        values (v_entry.workspace_id, v_lot.id, p_entry, v_entry.transaction_id, v_take);

        v_result := v_result || jsonb_build_object(
          'lot_id', v_lot.id, 'source_id', v_lot.source_id, 'amount_minor', v_take
        );
        v_remaining := v_remaining - v_take;
      end loop;

      if v_remaining > 0 then
        raise exception 'insufficient_source_funds|No hay saldo suficiente en la fuente seleccionada.'
          using errcode = 'AP006';
      end if;
    end loop;

    return v_result;
  end if;

  for v_lot in
    select l.id, l.source_id, l.amount_minor - app.lot_consumed(l.id) as remaining
    from public.funding_lots l
    where l.account_id = v_entry.account_id
      and l.status = 'ACTIVE'
    order by l.lot_date, l.created_at
    for update
  loop
    exit when v_remaining <= 0;
    continue when v_lot.remaining <= 0;

    v_take := least(v_remaining, v_lot.remaining);

    insert into public.source_allocations (
      workspace_id, lot_id, consumer_entry_id, consumer_transaction_id, amount_minor
    )
    values (v_entry.workspace_id, v_lot.id, p_entry, v_entry.transaction_id, v_take);

    v_result := v_result || jsonb_build_object(
      'lot_id', v_lot.id, 'source_id', v_lot.source_id, 'amount_minor', v_take
    );
    v_remaining := v_remaining - v_take;
  end loop;

  if v_remaining > 0 then
    raise exception 'insufficient_funds|No hay saldo suficiente en la cuenta seleccionada.'
      using errcode = 'AP006';
  end if;

  return v_result;
end;
$$;

set default_tablespace = '';

set default_table_access_method = heap;

create function app.create_lot(p_entry uuid, p_source uuid, p_lot_date date, p_amount_minor bigint, p_parent_lot uuid default NULL::uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_entry public.finance_entries;
  v_id uuid;
begin
  select * into v_entry from public.finance_entries where id = p_entry;

  insert into public.funding_lots (
    workspace_id, account_id, source_id, origin_entry_id, origin_transaction_id,
    lot_date, amount_minor, parent_lot_id
  )
  values (
    v_entry.workspace_id, v_entry.account_id, p_source, p_entry, v_entry.transaction_id,
    p_lot_date, p_amount_minor, p_parent_lot
  )
  returning id into v_id;

  return v_id;
end;
$$;



create function app.entry_funded(p_entry uuid) returns bigint
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(sum(
    case when kind = 'CONSUMPTION' then amount_minor else -amount_minor end
  ), 0)::bigint
  from public.source_allocations
  where consumer_entry_id = p_entry;
$$;



create function app.initial_source(p_workspace uuid) returns uuid
    language sql stable security definer
    set search_path to ''
    as $$
  select id from public.income_sources
  where workspace_id = p_workspace and code = 'INITIAL'
  limit 1;
$$;

create function app.extra_source(p_workspace uuid) returns uuid
    language sql stable security definer
    set search_path to ''
    as $$
  select id from public.income_sources
  where workspace_id = p_workspace and code = 'EXTRA'
  limit 1;
$$;



create function app.lot_consumed(p_lot uuid) returns bigint
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(sum(
    case when kind = 'CONSUMPTION' then amount_minor else -amount_minor end
  ), 0)::bigint
  from public.source_allocations
  where lot_id = p_lot;
$$;



create function app.release_funds(p_entry uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_allocation record;
begin
  for v_allocation in
    select sa.*
    from public.source_allocations sa
    where sa.consumer_entry_id = p_entry
      and sa.kind = 'CONSUMPTION'
      and not exists (
        select 1 from public.source_allocations r where r.reverses_id = sa.id
      )
  loop
    insert into public.source_allocations (
      workspace_id, lot_id, consumer_entry_id, consumer_transaction_id,
      kind, reverses_id, amount_minor
    )
    values (
      v_allocation.workspace_id, v_allocation.lot_id, v_allocation.consumer_entry_id,
      v_allocation.consumer_transaction_id, 'REVERSAL', v_allocation.id, v_allocation.amount_minor
    );
  end loop;
end;
$$;



create function app.revoke_lots_of_entry(p_entry uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_lot record;
begin
  for v_lot in
    select l.id, l.amount_minor, app.lot_consumed(l.id) as consumed
    from public.funding_lots l
    where l.origin_entry_id = p_entry and l.status = 'ACTIVE'
    for update
  loop
    if v_lot.consumed > 0 then
      raise exception 'lot_already_spent|Parte de ese dinero ya se ha gastado. Registra un ajuste en su lugar.'
        using errcode = 'AP006';
    end if;
    update public.funding_lots set status = 'REVERSED' where id = v_lot.id;
  end loop;
end;
$$;



create function public.close_month(p_workspace uuid, p_month date, p_idempotency_key text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_month date := date_trunc('month', p_month::timestamp)::date;
  v_current date;
  v_cached jsonb;
  v_summary jsonb;
  v_closure uuid;
  v_result jsonb;
begin
  perform app.require_owner(p_workspace);

  -- One close of a given month at a time: two OWNER tabs closing together
  -- used to both pass the "already closed" check and both write a closure
  -- event; the second now waits and is told the month is already closed.
  perform pg_advisory_xact_lock(hashtext('close_month'), hashtext(p_workspace::text || v_month::text));

  v_cached := app.claim_idempotency(p_workspace, 'close_month', p_idempotency_key, md5(v_month::text));
  if v_cached is not null then
    return v_cached;
  end if;

  select date_trunc('month', (now() at time zone w.timezone)::date::timestamp)::date
    into v_current
  from public.workspaces w where w.id = p_workspace;

  if v_month >= v_current then
    raise exception 'month_not_finished|Solo se puede cerrar un mes que ya ha terminado.' using errcode = 'AP004';
  end if;

  if exists (
    select 1 from public.monthly_closures
    where workspace_id = p_workspace and month = v_month and status = 'CLOSED'
  ) then
    raise exception 'already_closed|Ese mes ya está cerrado.' using errcode = 'AP004';
  end if;

  v_summary := public.month_summary(p_workspace, v_month);

  insert into public.monthly_closures (
    workspace_id, month, status, closed_by, snapshot,
    generated_minor, collected_minor, outstanding_minor, income_minor, expenses_minor, net_minor
  )
  values (
    p_workspace, v_month, 'CLOSED', auth.uid(), v_summary,
    (v_summary ->> 'generated_minor')::bigint,
    (v_summary ->> 'collected_minor')::bigint,
    (v_summary ->> 'outstanding_minor')::bigint,
    (v_summary ->> 'income_minor')::bigint,
    (v_summary ->> 'expenses_minor')::bigint,
    (v_summary ->> 'net_minor')::bigint
  )
  on conflict (workspace_id, month) do update
    set status = 'CLOSED', closed_at = now(), closed_by = auth.uid(),
        reopened_at = null, reopened_by = null, snapshot = excluded.snapshot,
        generated_minor = excluded.generated_minor, collected_minor = excluded.collected_minor,
        outstanding_minor = excluded.outstanding_minor, income_minor = excluded.income_minor,
        expenses_minor = excluded.expenses_minor, net_minor = excluded.net_minor
  returning id into v_closure;

  insert into public.monthly_closure_events (workspace_id, closure_id, event, actor_user_id)
  values (p_workspace, v_closure, 'CLOSED', auth.uid());

  perform app.log_audit(
    p_workspace, 'month.closed', 'monthly_closure', v_closure,
    format('Cierre de %s', to_char(v_month, 'YYYY-MM')), v_summary
  );

  v_result := jsonb_build_object('closure_id', v_closure, 'summary', v_summary);
  perform app.complete_idempotency(p_workspace, 'close_month', p_idempotency_key, v_result);
  return v_result;
end;
$$;



create function public.create_account(p_workspace uuid, p_name text, p_type account_type, p_opening_balance_minor bigint default 0, p_opening_date date default NULL::date, p_icon text default NULL::text, p_notes text default NULL::text) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_account uuid;
  v_transaction uuid;
  v_entry uuid;
  v_date date;
begin
  perform app.require_owner(p_workspace);

  insert into public.accounts (workspace_id, name, type, icon, notes)
  values (p_workspace, btrim(p_name), p_type, p_icon, p_notes)
  returning id into v_account;

  if coalesce(p_opening_balance_minor, 0) <> 0 then
    if p_opening_balance_minor < 0 then
      raise exception 'invalid_amount|El saldo inicial no puede ser negativo.' using errcode = 'AP003';
    end if;

    v_date := coalesce(p_opening_date, (now() at time zone (
      select timezone from public.workspaces where id = p_workspace))::date);

    -- Opening balance is a ledger movement, never a column (ADR-002, BR-62).
    insert into public.finance_transactions (
      workspace_id, type, occurred_on, description, source_id,
      gross_amount_minor, fee_amount_minor, net_amount_minor, created_by
    )
    values (
      p_workspace, 'OPENING', v_date, 'Saldo inicial', app.initial_source(p_workspace),
      p_opening_balance_minor, 0, p_opening_balance_minor, auth.uid()
    )
    returning id into v_transaction;

    v_entry := app.add_entry(v_transaction, v_account, p_opening_balance_minor, v_date);
    perform app.create_lot(v_entry, app.initial_source(p_workspace), v_date, p_opening_balance_minor);
  end if;

  perform app.log_audit(
    p_workspace, 'account.created', 'account', v_account, p_name,
    jsonb_build_object('opening_balance_minor', coalesce(p_opening_balance_minor, 0))
  );

  return v_account;
end;
$$;



create function public.month_close_checklist(p_workspace uuid, p_month date) returns jsonb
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



create function public.reconcile_account(p_account_id uuid, p_real_balance_minor bigint, p_occurred_on date, p_reason text default NULL::text, p_idempotency_key text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_account public.accounts;
  v_workspace uuid;
  v_cached jsonb;
  v_current bigint;
  v_difference bigint;
  v_transaction uuid;
  v_entry uuid;
  v_result jsonb;
begin
  select * into v_account from public.accounts where id = p_account_id;
  if v_account.id is null then
    raise exception 'account_not_found|La cuenta no existe.' using errcode = 'AP002';
  end if;
  v_workspace := v_account.workspace_id;
  perform app.require_owner(v_workspace);

  v_cached := app.claim_idempotency(
    v_workspace, 'reconcile_account', p_idempotency_key,
    md5(concat_ws('|', p_account_id, p_real_balance_minor, p_occurred_on, coalesce(p_reason, '')))
  );
  if v_cached is not null then
    return v_cached;
  end if;

  perform app.assert_month_open(v_workspace, p_occurred_on);

  select balance_minor into v_current from public.account_balances where account_id = p_account_id;
  v_difference := p_real_balance_minor - coalesce(v_current, 0);

  if v_difference = 0 then
    v_result := jsonb_build_object('difference_minor', 0, 'transaction_id', null);
    perform app.complete_idempotency(v_workspace, 'reconcile_account', p_idempotency_key, v_result);
    return v_result;
  end if;

  insert into public.finance_transactions (
    workspace_id, type, occurred_on, description, notes,
    gross_amount_minor, fee_amount_minor, net_amount_minor, source_id, created_by
  )
  values (
    v_workspace, 'ADJUSTMENT', p_occurred_on, format('Conciliación %s', v_account.name), p_reason,
    abs(v_difference), 0, abs(v_difference),
    case when v_difference > 0 then app.initial_source(v_workspace) else null end,
    auth.uid()
  )
  returning id into v_transaction;

  v_entry := app.add_entry(v_transaction, p_account_id, v_difference, p_occurred_on);

  if v_difference > 0 then
    perform app.create_lot(v_entry, app.initial_source(v_workspace), p_occurred_on, v_difference);
  else
    perform app.consume_funds(v_entry, abs(v_difference), null);
  end if;

  perform app.log_audit(
    v_workspace, 'account.adjusted', 'account', p_account_id,
    format('Conciliación: %s €', to_char(v_difference / 100.0, 'FM999G999D00')),
    jsonb_build_object(
      'previous_minor', v_current, 'new_minor', p_real_balance_minor,
      'difference_minor', v_difference, 'reason', p_reason
    )
  );

  v_result := jsonb_build_object('difference_minor', v_difference, 'transaction_id', v_transaction);
  perform app.complete_idempotency(v_workspace, 'reconcile_account', p_idempotency_key, v_result);
  return v_result;
end;
$$;



create function public.record_expense(p_workspace uuid, p_account_id uuid, p_category_id uuid, p_amount_minor bigint, p_occurred_on date, p_description text default NULL::text, p_notes text default NULL::text, p_funding jsonb default NULL::jsonb, p_idempotency_key text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_cached jsonb;
  v_transaction uuid;
  v_entry uuid;
  v_funding jsonb;
  v_result jsonb;
begin
  perform app.require_owner(p_workspace);

  v_cached := app.claim_idempotency(
    p_workspace, 'record_expense', p_idempotency_key,
    md5(concat_ws('|', p_account_id, p_category_id, p_amount_minor, p_occurred_on,
                  coalesce(p_description, ''), coalesce(p_notes, ''), coalesce(p_funding::text, 'fifo')))
  );
  if v_cached is not null then
    return v_cached;
  end if;

  if p_amount_minor <= 0 then
    raise exception 'invalid_amount|El importe debe ser mayor que cero.' using errcode = 'AP003';
  end if;

  perform app.assert_month_open(p_workspace, p_occurred_on);

  insert into public.finance_transactions (
    workspace_id, type, occurred_on, description, notes, category_id,
    gross_amount_minor, fee_amount_minor, net_amount_minor, created_by
  )
  values (
    p_workspace, 'EXPENSE', p_occurred_on, p_description, p_notes, p_category_id,
    p_amount_minor, 0, p_amount_minor, auth.uid()
  )
  returning id into v_transaction;

  v_entry := app.add_entry(v_transaction, p_account_id, -p_amount_minor, p_occurred_on);
  v_funding := app.consume_funds(v_entry, p_amount_minor, p_funding);

  perform app.log_audit(
    p_workspace, 'expense.created', 'finance_transaction', v_transaction,
    coalesce(p_description, 'Gasto'),
    jsonb_build_object('amount_minor', p_amount_minor, 'funding', v_funding)
  );

  v_result := jsonb_build_object('transaction_id', v_transaction, 'funding', v_funding);
  perform app.complete_idempotency(p_workspace, 'record_expense', p_idempotency_key, v_result);
  return v_result;
end;
$$;



create function public.record_income(p_workspace uuid, p_account_id uuid, p_source_id uuid, p_gross_amount_minor bigint, p_fee_amount_minor bigint, p_occurred_on date, p_description text default NULL::text, p_notes text default NULL::text, p_expectation_id uuid default NULL::uuid, p_idempotency_key text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_cached jsonb;
  v_net bigint;
  v_transaction uuid;
  v_entry uuid;
  v_lot uuid;
  v_result jsonb;
begin
  perform app.require_owner(p_workspace);

  v_cached := app.claim_idempotency(
    p_workspace, 'record_income', p_idempotency_key,
    md5(concat_ws('|', p_account_id, p_source_id, p_gross_amount_minor, p_fee_amount_minor, p_occurred_on,
                  coalesce(p_description, ''), coalesce(p_notes, ''), coalesce(p_expectation_id::text, '')))
  );
  if v_cached is not null then
    return v_cached;
  end if;

  v_net := p_gross_amount_minor - coalesce(p_fee_amount_minor, 0);
  if p_gross_amount_minor <= 0 or v_net <= 0 then
    raise exception 'invalid_amount|El importe debe ser mayor que cero.' using errcode = 'AP003';
  end if;

  perform app.assert_month_open(p_workspace, p_occurred_on);

  insert into public.finance_transactions (
    workspace_id, type, occurred_on, description, notes, source_id,
    gross_amount_minor, fee_amount_minor, net_amount_minor, income_expectation_id, created_by
  )
  values (
    p_workspace, 'INCOME', p_occurred_on, p_description, p_notes, p_source_id,
    p_gross_amount_minor, coalesce(p_fee_amount_minor, 0), v_net, p_expectation_id, auth.uid()
  )
  returning id into v_transaction;

  -- Fees never enter the account: the lot is the net amount (BR-65).
  v_entry := app.add_entry(v_transaction, p_account_id, v_net, p_occurred_on);
  v_lot := app.create_lot(v_entry, p_source_id, p_occurred_on, v_net);

  if p_expectation_id is not null then
    update public.income_expectations
    set status = 'CONFIRMED', confirmed_transaction_id = v_transaction, resolved_at = now()
    where id = p_expectation_id and workspace_id = p_workspace and status = 'PENDING';
  end if;

  perform app.log_audit(
    p_workspace, 'income.created', 'finance_transaction', v_transaction,
    coalesce(p_description, 'Ingreso'),
    jsonb_build_object('net_amount_minor', v_net, 'source_id', p_source_id)
  );

  v_result := jsonb_build_object('transaction_id', v_transaction, 'lot_id', v_lot, 'net_amount_minor', v_net);
  perform app.complete_idempotency(p_workspace, 'record_income', p_idempotency_key, v_result);
  return v_result;
end;
$$;



create function public.record_transfer(p_workspace uuid, p_from_account_id uuid, p_to_account_id uuid, p_amount_minor bigint, p_occurred_on date, p_description text default NULL::text, p_notes text default NULL::text, p_idempotency_key text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_cached jsonb;
  v_transaction uuid;
  v_out_entry uuid;
  v_in_entry uuid;
  v_group uuid := gen_random_uuid();
  v_funding jsonb;
  v_item record;
  v_origin public.funding_lots;
  v_result jsonb;
begin
  perform app.require_owner(p_workspace);

  v_cached := app.claim_idempotency(
    p_workspace, 'record_transfer', p_idempotency_key,
    md5(concat_ws('|', p_from_account_id, p_to_account_id, p_amount_minor, p_occurred_on,
                  coalesce(p_description, ''), coalesce(p_notes, '')))
  );
  if v_cached is not null then
    return v_cached;
  end if;

  if p_from_account_id = p_to_account_id then
    raise exception 'same_account|Elige dos cuentas distintas.' using errcode = 'AP003';
  end if;
  if p_amount_minor <= 0 then
    raise exception 'invalid_amount|El importe debe ser mayor que cero.' using errcode = 'AP003';
  end if;

  perform app.assert_month_open(p_workspace, p_occurred_on);

  insert into public.finance_transactions (
    workspace_id, type, occurred_on, description, notes,
    gross_amount_minor, fee_amount_minor, net_amount_minor, transfer_group_id, created_by
  )
  values (
    p_workspace, 'TRANSFER', p_occurred_on, p_description, p_notes,
    p_amount_minor, 0, p_amount_minor, v_group, auth.uid()
  )
  returning id into v_transaction;

  v_out_entry := app.add_entry(v_transaction, p_from_account_id, -p_amount_minor, p_occurred_on);
  v_in_entry := app.add_entry(v_transaction, p_to_account_id, p_amount_minor, p_occurred_on);

  v_funding := app.consume_funds(v_out_entry, p_amount_minor, null);

  for v_item in
    select (item ->> 'lot_id')::uuid as lot_id,
           (item ->> 'source_id')::uuid as source_id,
           (item ->> 'amount_minor')::bigint as amount_minor
    from jsonb_array_elements(v_funding) item
  loop
    select * into v_origin from public.funding_lots where id = v_item.lot_id;
    perform app.create_lot(v_in_entry, v_item.source_id, v_origin.lot_date, v_item.amount_minor, v_item.lot_id);
  end loop;

  perform app.log_audit(
    p_workspace, 'transfer.created', 'finance_transaction', v_transaction,
    'Transferencia entre cuentas',
    jsonb_build_object('amount_minor', p_amount_minor, 'composition', v_funding)
  );

  v_result := jsonb_build_object('transaction_id', v_transaction, 'composition', v_funding);
  perform app.complete_idempotency(p_workspace, 'record_transfer', p_idempotency_key, v_result);
  return v_result;
end;
$$;



create function public.reopen_month(p_workspace uuid, p_month date, p_reason text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_month date := date_trunc('month', p_month::timestamp)::date;
  v_closure public.monthly_closures;
begin
  perform app.require_owner(p_workspace);

  select * into v_closure from public.monthly_closures
  where workspace_id = p_workspace and month = v_month for update;

  if v_closure.id is null then
    raise exception 'closure_not_found|Ese mes no está cerrado.' using errcode = 'AP002';
  end if;
  if v_closure.status = 'REOPENED' then
    raise exception 'already_reopened|Ese mes ya está reabierto.' using errcode = 'AP004';
  end if;

  update public.monthly_closures
  set status = 'REOPENED', reopened_at = now(), reopened_by = auth.uid()
  where id = v_closure.id;

  insert into public.monthly_closure_events (workspace_id, closure_id, event, actor_user_id, reason)
  values (p_workspace, v_closure.id, 'REOPENED', auth.uid(), p_reason);

  perform app.log_audit(
    p_workspace, 'month.reopened', 'monthly_closure', v_closure.id,
    format('Reapertura de %s', to_char(v_month, 'YYYY-MM')),
    jsonb_build_object('reason', p_reason)
  );

  return jsonb_build_object('closure_id', v_closure.id, 'status', 'REOPENED');
end;
$$;



create function public.void_finance_transaction(p_transaction uuid, p_reason text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_transaction public.finance_transactions;
  v_entry public.finance_entries;
  v_expectations integer := 0;
begin
  select * into v_transaction from public.finance_transactions where id = p_transaction for update;
  if v_transaction.id is null then
    raise exception 'transaction_not_found|No hemos encontrado el movimiento.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_transaction.workspace_id);

  if v_transaction.status = 'VOIDED' then
    raise exception 'already_voided|El movimiento ya está anulado.' using errcode = 'AP004';
  end if;
  if v_transaction.payment_id is not null then
    raise exception 'linked_to_payment|Este movimiento pertenece a un pago. Anula el pago.' using errcode = 'AP004';
  end if;

  perform app.assert_month_open(v_transaction.workspace_id, v_transaction.occurred_on);

  for v_entry in select * from public.finance_entries where transaction_id = p_transaction loop
    if v_entry.amount_minor > 0 then
      perform app.revoke_lots_of_entry(v_entry.id);
    else
      perform app.release_funds(v_entry.id);
    end if;
  end loop;

  update public.finance_transactions
  set status = 'VOIDED', voided_at = now(), voided_by = auth.uid()
  where id = p_transaction;

  with reopened as (
    update public.income_expectations
       set status = 'PENDING', confirmed_transaction_id = null, resolved_at = null
     where confirmed_transaction_id = p_transaction and status = 'CONFIRMED'
    returning id
  )
  select count(*) into v_expectations from reopened;

  perform app.log_audit(
    v_transaction.workspace_id,
    case v_transaction.type
      when 'EXPENSE' then 'expense.voided'
      when 'INCOME' then 'income.voided'
      else 'transaction.voided'
    end,
    'finance_transaction', p_transaction, 'Movimiento anulado',
    jsonb_build_object('reason', p_reason, 'expectations_reopened', v_expectations)
  );

  return jsonb_build_object('transaction_id', p_transaction, 'status', 'VOIDED', 'expectations_reopened', v_expectations);
end;
$$;

create table public.accounts (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    name text not null,
    type public.account_type default 'OTHER'::public.account_type not null,
    currency public.currency_code default 'EUR' not null,
    icon text,
    notes text,
    sort_order smallint default 0 not null,
    active boolean default true not null,
    archived_at timestamp with time zone,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    constraint accounts_name_check check (((length(btrim(name)) >= 1) and (length(btrim(name)) <= 60))),
    constraint accounts_notes_check check (((notes is null) or (length(notes) <= 500)))
);

create table public.expense_categories (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    name text not null,
    icon text,
    color text,
    sort_order smallint default 0 not null,
    archived_at timestamp with time zone,
    created_at timestamp with time zone default now() not null,
    constraint expense_categories_name_check check (((length(btrim(name)) >= 1) and (length(btrim(name)) <= 60)))
);

create table public.funding_lots (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    account_id uuid not null,
    source_id uuid not null,
    origin_entry_id uuid not null,
    origin_transaction_id uuid not null,
    lot_date date not null,
    amount_minor public.money_minor not null,
    parent_lot_id uuid,
    status public.funding_lot_status default 'ACTIVE'::public.funding_lot_status not null,
    created_at timestamp with time zone default now() not null,
    constraint funding_lots_amount_minor_check check (((amount_minor)::bigint > 0))
);

create table public.source_allocations (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    lot_id uuid not null,
    consumer_entry_id uuid not null,
    consumer_transaction_id uuid not null,
    kind public.funding_allocation_kind default 'CONSUMPTION'::public.funding_allocation_kind not null,
    reverses_id uuid,
    amount_minor public.money_minor not null,
    created_at timestamp with time zone default now() not null,
    constraint source_allocations_amount_minor_check check (((amount_minor)::bigint > 0)),
    constraint source_allocations_reversal_consistency check (((kind = 'REVERSAL'::public.funding_allocation_kind) = (reverses_id is not null)))
);

create table public.finance_entries (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    transaction_id uuid not null,
    account_id uuid not null,
    amount_minor public.money_minor not null,
    occurred_on date not null,
    created_at timestamp with time zone default now() not null,
    constraint finance_entries_amount_minor_check check (((amount_minor)::bigint <> 0))
);

create table public.finance_transactions (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    type public.transaction_type not null,
    occurred_on date not null,
    occurred_at timestamp with time zone default now() not null,
    description text,
    notes text,
    category_id uuid,
    source_id uuid,
    gross_amount_minor public.money_minor not null,
    fee_amount_minor public.money_minor default 0 not null,
    net_amount_minor public.money_minor not null,
    currency public.currency_code default 'EUR' not null,
    payment_id uuid,
    income_expectation_id uuid,
    transfer_group_id uuid,
    reverses_transaction_id uuid,
    status public.transaction_status default 'ACTIVE'::public.transaction_status not null,
    voided_at timestamp with time zone,
    voided_by uuid,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    mirror_part text default 'BASE'::text not null,
    constraint finance_transactions_description_check check (((description is null) or (length(description) <= 200))),
    constraint finance_transactions_expense_needs_category check (((type <> 'EXPENSE'::public.transaction_type) or (category_id is not null))),
    constraint finance_transactions_fee_amount_minor_check check (((fee_amount_minor)::bigint >= 0)),
    constraint finance_transactions_gross_amount_minor_check check (((gross_amount_minor)::bigint >= 0)),
    constraint finance_transactions_inflow_needs_source check (((type <> all (array['INCOME'::public.transaction_type, 'OPENING'::public.transaction_type])) or (source_id is not null))),
    constraint finance_transactions_mirror_part_check check ((mirror_part = any (array['BASE'::text, 'EXTRA'::text]))),
    constraint finance_transactions_net check (((net_amount_minor)::bigint = ((gross_amount_minor)::bigint - (fee_amount_minor)::bigint))),
    constraint finance_transactions_notes_check check (((notes is null) or (length(notes) <= 2000))),
    constraint finance_transactions_void_consistency check (((status = 'VOIDED'::public.transaction_status) = (voided_at is not null)))
);

comment on column public.finance_transactions.mirror_part is 'For a row mirroring a payment: BASE (the agreed amount, or the base part of a refund) or EXTRA (the voluntary extra, or its refund) (0054).';

create table public.income_expectations (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    rule_id uuid not null,
    source_id uuid not null,
    expected_on date not null,
    expected_amount_minor public.money_minor,
    status public.expectation_status default 'PENDING'::public.expectation_status not null,
    confirmed_transaction_id uuid,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone default now() not null,
    constraint income_expectations_confirmation check (((status <> 'CONFIRMED'::public.expectation_status) or (confirmed_transaction_id is not null))),
    constraint income_expectations_resolution check (((status = 'PENDING'::public.expectation_status) = (resolved_at is null)))
);

create table public.income_sources (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    code text not null,
    name text not null,
    icon text,
    is_system boolean default false not null,
    sort_order smallint default 0 not null,
    archived_at timestamp with time zone,
    created_at timestamp with time zone default now() not null,
    constraint income_sources_code_check check ((code ~ '^[A-Z_]{2,32}$'::text)),
    constraint income_sources_name_check check (((length(btrim(name)) >= 1) and (length(btrim(name)) <= 60)))
);

create table public.monthly_closure_events (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    closure_id uuid not null,
    event public.closure_event not null,
    actor_user_id uuid,
    reason text,
    created_at timestamp with time zone default now() not null,
    constraint monthly_closure_events_reason_check check (((reason is null) or (length(reason) <= 500)))
);

create table public.monthly_closures (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    month date not null,
    status public.closure_status default 'CLOSED'::public.closure_status not null,
    closed_at timestamp with time zone default now() not null,
    closed_by uuid,
    reopened_at timestamp with time zone,
    reopened_by uuid,
    snapshot jsonb not null,
    generated_minor public.money_minor default 0 not null,
    collected_minor public.money_minor default 0 not null,
    outstanding_minor public.money_minor default 0 not null,
    income_minor public.money_minor default 0 not null,
    expenses_minor public.money_minor default 0 not null,
    net_minor public.money_minor default 0 not null,
    created_at timestamp with time zone default now() not null,
    constraint monthly_closures_month_is_first_day check ((extract(day from month) = (1)::numeric)),
    constraint monthly_closures_reopen_consistency check (((status = 'REOPENED'::public.closure_status) = (reopened_at is not null)))
);

create table public.recurring_income_rules (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    source_id uuid not null,
    account_id uuid,
    frequency public.recurrence_frequency default 'MONTHLY'::public.recurrence_frequency not null,
    day_of_month smallint not null,
    expected_amount_minor public.money_minor,
    active boolean default true not null,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    constraint recurring_income_rules_day_of_month_check check (((day_of_month >= 1) and (day_of_month <= 31))),
    constraint recurring_income_rules_expected_amount_minor_check check (((expected_amount_minor is null) or ((expected_amount_minor)::bigint > 0)))
);

alter table only public.accounts
    add constraint accounts_pkey primary key (id);

alter table only public.accounts
    add constraint accounts_unique_name unique (workspace_id, name);

alter table only public.expense_categories
    add constraint expense_categories_pkey primary key (id);

alter table only public.expense_categories
    add constraint expense_categories_unique_name unique (workspace_id, name);

alter table only public.finance_entries
    add constraint finance_entries_pkey primary key (id);

alter table only public.finance_transactions
    add constraint finance_transactions_pkey primary key (id);

alter table only public.funding_lots
    add constraint funding_lots_pkey primary key (id);

alter table only public.income_expectations
    add constraint income_expectations_pkey primary key (id);

alter table only public.income_expectations
    add constraint income_expectations_unique unique (rule_id, expected_on);

alter table only public.income_sources
    add constraint income_sources_pkey primary key (id);

alter table only public.income_sources
    add constraint income_sources_unique_code unique (workspace_id, code);

alter table only public.monthly_closure_events
    add constraint monthly_closure_events_pkey primary key (id);

alter table only public.monthly_closures
    add constraint monthly_closures_pkey primary key (id);

alter table only public.monthly_closures
    add constraint monthly_closures_unique unique (workspace_id, month);

alter table only public.recurring_income_rules
    add constraint recurring_income_rules_pkey primary key (id);

alter table only public.source_allocations
    add constraint source_allocations_pkey primary key (id);

create index finance_entries_account on public.finance_entries using btree (account_id, occurred_on desc);

create index finance_entries_transaction on public.finance_entries using btree (transaction_id);

create index finance_entries_workspace on public.finance_entries using btree (workspace_id, occurred_on desc);

create index finance_transactions_by_type on public.finance_transactions using btree (workspace_id, type, occurred_on desc);

create index finance_transactions_category on public.finance_transactions using btree (category_id, occurred_on desc);

create unique index finance_transactions_one_mirror_per_payment on public.finance_transactions using btree (payment_id, mirror_part) where ((payment_id is not null) and (status = 'ACTIVE'::public.transaction_status));

create index finance_transactions_recent on public.finance_transactions using btree (workspace_id, occurred_on desc);

create index finance_transactions_source on public.finance_transactions using btree (source_id, occurred_on desc);

create index finance_transactions_transfer on public.finance_transactions using btree (transfer_group_id) where (transfer_group_id is not null);

create index finance_transactions_voided_by_fk on public.finance_transactions using btree (voided_by);

create index source_allocations_consumer_transaction_id_fk on public.source_allocations using btree (consumer_transaction_id);

create index recurring_income_rules_account_id_fk on public.recurring_income_rules using btree (account_id);

create index funding_lots_workspace_id_fk on public.funding_lots using btree (workspace_id);

create index income_expectations_source_id_fk on public.income_expectations using btree (source_id);

create index funding_lots_origin_transaction_id_fk on public.funding_lots using btree (origin_transaction_id);

create index monthly_closures_closed_by_fk on public.monthly_closures using btree (closed_by);

create index finance_transactions_created_by_fk on public.finance_transactions using btree (created_by);

create index recurring_income_rules_workspace_id_fk on public.recurring_income_rules using btree (workspace_id);

create index finance_transactions_reverses_transaction_id_fk on public.finance_transactions using btree (reverses_transaction_id);

create index funding_lots_parent_lot_id_fk on public.funding_lots using btree (parent_lot_id);

create index source_allocations_reverses_id_fk on public.source_allocations using btree (reverses_id);

create index recurring_income_rules_source_id_fk on public.recurring_income_rules using btree (source_id);

create index monthly_closure_events_workspace_id_fk on public.monthly_closure_events using btree (workspace_id);

create index source_allocations_workspace_id_fk on public.source_allocations using btree (workspace_id);

create index monthly_closures_reopened_by_fk on public.monthly_closures using btree (reopened_by);

create index monthly_closure_events_actor_user_id_fk on public.monthly_closure_events using btree (actor_user_id);

create index income_expectations_confirmed_transaction_id_fk on public.income_expectations using btree (confirmed_transaction_id);

create index finance_transactions_income_expectation_id_fk on public.finance_transactions using btree (income_expectation_id);

create index funding_lots_fifo on public.funding_lots using btree (account_id, lot_date, created_at) where (status = 'ACTIVE'::public.funding_lot_status);

create index funding_lots_origin on public.funding_lots using btree (origin_entry_id);

create index funding_lots_source on public.funding_lots using btree (source_id);

create index income_expectations_pending on public.income_expectations using btree (workspace_id, expected_on) where (status = 'PENDING'::public.expectation_status);

create index monthly_closure_events_closure on public.monthly_closure_events using btree (closure_id, created_at desc);

create index source_allocations_entry on public.source_allocations using btree (consumer_entry_id);

create index source_allocations_lot on public.source_allocations using btree (lot_id);

create trigger accounts_operational_mode before insert or delete or update on public.accounts for each statement execute function app.guard_operational_mode();

create trigger accounts_touch before update on public.accounts for each row execute function app.touch_updated_at();

create trigger expense_categories_operational_mode before insert or delete or update on public.expense_categories for each statement execute function app.guard_operational_mode();

create constraint trigger finance_entries_integrity after insert or delete or update on public.finance_entries deferrable initially deferred for each row execute function app.check_entry_integrity();

create trigger finance_entries_operational_mode before insert or delete or update on public.finance_entries for each statement execute function app.guard_operational_mode();

create constraint trigger finance_transactions_integrity after insert or update on public.finance_transactions deferrable initially deferred for each row execute function app.check_transaction_integrity();

create trigger finance_transactions_operational_mode before insert or delete or update on public.finance_transactions for each statement execute function app.guard_operational_mode();

create trigger finance_transactions_touch before update on public.finance_transactions for each row execute function app.touch_updated_at();

create trigger funding_lots_operational_mode before insert or delete or update on public.funding_lots for each statement execute function app.guard_operational_mode();

create trigger monthly_closure_events_operational_mode before insert or delete or update on public.monthly_closure_events for each statement execute function app.guard_operational_mode();

create trigger monthly_closures_operational_mode before insert or delete or update on public.monthly_closures for each statement execute function app.guard_operational_mode();

create trigger recurring_income_rules_touch before update on public.recurring_income_rules for each row execute function app.touch_updated_at();

create constraint trigger source_allocations_integrity after insert or delete or update on public.source_allocations deferrable initially deferred for each row execute function app.check_source_allocation();

create trigger source_allocations_operational_mode before insert or delete or update on public.source_allocations for each statement execute function app.guard_operational_mode();

alter table only public.accounts
    add constraint accounts_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.expense_categories
    add constraint expense_categories_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.finance_entries
    add constraint finance_entries_account_id_fkey foreign key (account_id) references public.accounts(id) on delete restrict;

alter table only public.finance_entries
    add constraint finance_entries_transaction_id_fkey foreign key (transaction_id) references public.finance_transactions(id) on delete cascade;

alter table only public.finance_entries
    add constraint finance_entries_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.finance_transactions
    add constraint finance_transactions_category_id_fkey foreign key (category_id) references public.expense_categories(id) on delete restrict;

alter table only public.finance_transactions
    add constraint finance_transactions_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.finance_transactions
    add constraint finance_transactions_expectation_fk foreign key (income_expectation_id) references public.income_expectations(id) on delete restrict;

alter table only public.finance_transactions
    add constraint finance_transactions_reverses_transaction_id_fkey foreign key (reverses_transaction_id) references public.finance_transactions(id) on delete restrict;

alter table only public.finance_transactions
    add constraint finance_transactions_source_id_fkey foreign key (source_id) references public.income_sources(id) on delete restrict;

alter table only public.finance_transactions
    add constraint finance_transactions_voided_by_fkey foreign key (voided_by) references public.profiles(id) on delete restrict;

alter table only public.finance_transactions
    add constraint finance_transactions_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.funding_lots
    add constraint funding_lots_account_id_fkey foreign key (account_id) references public.accounts(id) on delete restrict;

alter table only public.funding_lots
    add constraint funding_lots_origin_entry_id_fkey foreign key (origin_entry_id) references public.finance_entries(id) on delete cascade;

alter table only public.funding_lots
    add constraint funding_lots_origin_transaction_id_fkey foreign key (origin_transaction_id) references public.finance_transactions(id) on delete cascade;

alter table only public.funding_lots
    add constraint funding_lots_parent_lot_id_fkey foreign key (parent_lot_id) references public.funding_lots(id) on delete restrict;

alter table only public.funding_lots
    add constraint funding_lots_source_id_fkey foreign key (source_id) references public.income_sources(id) on delete restrict;

alter table only public.funding_lots
    add constraint funding_lots_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.income_expectations
    add constraint income_expectations_confirmed_transaction_id_fkey foreign key (confirmed_transaction_id) references public.finance_transactions(id) on delete restrict;

alter table only public.income_expectations
    add constraint income_expectations_rule_id_fkey foreign key (rule_id) references public.recurring_income_rules(id) on delete restrict;

alter table only public.income_expectations
    add constraint income_expectations_source_id_fkey foreign key (source_id) references public.income_sources(id) on delete restrict;

alter table only public.income_expectations
    add constraint income_expectations_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.income_sources
    add constraint income_sources_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.monthly_closure_events
    add constraint monthly_closure_events_actor_user_id_fkey foreign key (actor_user_id) references public.profiles(id) on delete restrict;

alter table only public.monthly_closure_events
    add constraint monthly_closure_events_closure_id_fkey foreign key (closure_id) references public.monthly_closures(id) on delete restrict;

alter table only public.monthly_closure_events
    add constraint monthly_closure_events_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.monthly_closures
    add constraint monthly_closures_closed_by_fkey foreign key (closed_by) references public.profiles(id) on delete restrict;

alter table only public.monthly_closures
    add constraint monthly_closures_reopened_by_fkey foreign key (reopened_by) references public.profiles(id) on delete restrict;

alter table only public.monthly_closures
    add constraint monthly_closures_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.recurring_income_rules
    add constraint recurring_income_rules_account_id_fkey foreign key (account_id) references public.accounts(id) on delete restrict;

alter table only public.recurring_income_rules
    add constraint recurring_income_rules_source_id_fkey foreign key (source_id) references public.income_sources(id) on delete restrict;

alter table only public.recurring_income_rules
    add constraint recurring_income_rules_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.source_allocations
    add constraint source_allocations_consumer_entry_id_fkey foreign key (consumer_entry_id) references public.finance_entries(id) on delete cascade;

alter table only public.source_allocations
    add constraint source_allocations_consumer_transaction_id_fkey foreign key (consumer_transaction_id) references public.finance_transactions(id) on delete cascade;

alter table only public.source_allocations
    add constraint source_allocations_lot_id_fkey foreign key (lot_id) references public.funding_lots(id) on delete restrict;

alter table only public.source_allocations
    add constraint source_allocations_reverses_id_fkey foreign key (reverses_id) references public.source_allocations(id) on delete restrict;

alter table only public.source_allocations
    add constraint source_allocations_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;
