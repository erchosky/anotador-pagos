-- 09_read_models
-- Read models: the views the screens read and the summary functions
-- (month, coverage, series, extras, analytics). Balance views aggregate each
-- installment once with the same expression as `app.period_allocated`.
--
-- The `client_*` views and `monthly_obligations` run as their owner on
-- purpose (security_barrier, not security_invoker): the base tables are
-- OWNER-only under RLS and the membership filter (`app.can_read_agreement`)
-- lives inside each view. They are the CLIENT's whole read surface.

set check_function_bodies = off;

create function public.agreement_health(p_workspace uuid) returns jsonb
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

create function public.extras_summary(p_workspace uuid, p_today date default NULL::date) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_tz text;
  v_today date;
  v_month date;
  v_year date;
begin
  perform app.require_owner(p_workspace);
  select timezone into v_tz from public.workspaces where id = p_workspace;
  v_today := coalesce(p_today, (now() at time zone v_tz)::date);
  v_month := date_trunc('month', v_today::timestamp)::date;
  v_year := date_trunc('year', v_today::timestamp)::date;

  return (
    with live as (
      select p.id, p.extra_minor::bigint - app.payment_extra_refunded(p.id) as net, (p.paid_at at time zone v_tz)::date as d
      from public.payments p
      where p.workspace_id = p_workspace and p.kind = 'PAYMENT' and p.status = 'RECORDED' and p.extra_minor > 0
    )
    select jsonb_build_object(
      'month_minor', coalesce(sum(net) filter (where d >= v_month and d < (v_month + interval '1 month')::date), 0),
      'year_minor', coalesce(sum(net) filter (where d >= v_year and d < (v_year + interval '1 year')::date), 0),
      'total_minor', coalesce(sum(net), 0),
      'count', count(*)
    )
    from live
  );
end;
$$;



create function public.coverage_summary(p_agreement uuid) returns jsonb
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



create function public.expenses_by_category(p_workspace uuid, p_from date, p_to date) returns table(category_id uuid, name text, amount_minor bigint, transaction_count integer)
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  perform app.require_owner(p_workspace);

  return query
  select c.id, c.name, sum(t.net_amount_minor)::bigint, count(*)::integer
  from public.finance_transactions t
  join public.expense_categories c on c.id = t.category_id
  where t.workspace_id = p_workspace
    and t.status = 'ACTIVE'
    and t.type = 'EXPENSE'
    and t.occurred_on between p_from and p_to
  group by c.id, c.name
  order by 3 desc;
end;
$$;



create function public.income_by_source(p_workspace uuid, p_from date, p_to date) returns table(source_id uuid, name text, amount_minor bigint, transaction_count integer)
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  perform app.require_owner(p_workspace);

  return query
  select s.id, s.name, sum(t.net_amount_minor)::bigint, count(*)::integer
  from public.finance_transactions t
  join public.income_sources s on s.id = t.source_id
  where t.workspace_id = p_workspace
    and t.status = 'ACTIVE'
    and t.type in ('INCOME', 'OPENING')
    and t.occurred_on between p_from and p_to
  group by s.id, s.name
  order by 3 desc;
end;
$$;



create function public.month_summary(p_workspace uuid, p_month date) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_tz text;
  v_month date := date_trunc('month', p_month::timestamp)::date;
  v_next date := (v_month + interval '1 month')::date;
  v_from timestamptz;
  v_to timestamptz;
  v_generated bigint;
  v_collected bigint;
  v_outstanding bigint;
  v_overpaid bigint;
  v_gross bigint;
  v_refunds bigint;
  v_extras bigint;
  v_extras_refunded bigint;
  v_income bigint;
  v_expenses bigint;
  v_refund_tx bigint;
  v_adjustments bigint;
  v_by_source jsonb;
  v_by_category jsonb;
  v_by_method jsonb;
  v_by_account jsonb;
  v_periods jsonb;
  v_rate bigint;
begin
  perform app.require_owner(p_workspace);
  select timezone into v_tz from public.workspaces where id = p_workspace;
  v_from := v_month::timestamp at time zone v_tz;
  v_to := v_next::timestamp at time zone v_tz;

  with weeks as (
    select bp.id, bp.starts_on, bp.ends_on, bp.voided_at, bp.amount_due_minor as due, al.net as allocated
    from public.billing_periods bp
    cross join lateral (
      select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
      from public.payment_allocations pa
      join public.payments p on p.id = pa.payment_id
      where pa.billing_period_id = bp.id and p.status = 'RECORDED'
    ) al
    where bp.workspace_id = p_workspace and bp.month_key = v_month and bp.voided_at is null
  )
  select coalesce(sum(due), 0),
         coalesce(sum(least(allocated, due)), 0),
         coalesce(sum(greatest(due - allocated, 0)), 0),
         coalesce(sum(greatest(allocated - due, 0)), 0),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'starts_on', starts_on, 'ends_on', ends_on,
           'due_minor', due,
           'allocated_minor', allocated,
           'outstanding_minor', greatest(due - allocated, 0),
           'status', app.billing_status(due, allocated, voided_at)
         ) order by starts_on), '[]'::jsonb)
    into v_generated, v_collected, v_outstanding, v_overpaid, v_periods
  from weeks;

  -- The rate of the month is the rate of the agreement whose installments the
  -- month holds; a month without installments yet answers with the newest
  -- agreement that is not ended. Never the oldest agreement of the space
  -- (0057): a paused earlier agreement used to lend its rate to the figure.
  select r.amount_minor into v_rate
  from public.agreement_rates r
  where r.agreement_id = coalesce(
          (select bp.agreement_id from public.billing_periods bp
            where bp.workspace_id = p_workspace and bp.month_key = v_month and bp.voided_at is null
            order by bp.starts_on limit 1),
          (select a.id from public.agreements a
            where a.workspace_id = p_workspace and a.status in ('ACTIVE', 'PAUSED')
            order by a.starts_on desc limit 1))
    and r.effective_from <= v_month and (r.effective_until is null or v_month < r.effective_until)
  limit 1;

  select coalesce(sum(p.amount_minor) filter (where p.kind = 'PAYMENT'), 0),
         coalesce(sum(p.amount_minor) filter (where p.kind = 'REFUND'), 0),
         coalesce(sum(p.extra_minor) filter (where p.kind = 'PAYMENT'), 0),
         coalesce(sum(p.extra_minor) filter (where p.kind = 'REFUND'), 0)
    into v_gross, v_refunds, v_extras, v_extras_refunded
  from public.payments p
  where p.workspace_id = p_workspace
    and p.status = 'RECORDED'
    and p.paid_at >= v_from
    and p.paid_at < v_to;

  select coalesce(jsonb_object_agg(coalesce(pm.name, 'Sin método'), x.total), '{}'::jsonb) into v_by_method
  from (
    select p.payment_method_id,
           sum(case when p.kind = 'PAYMENT' then p.amount_minor else -p.amount_minor end) as total
    from public.payments p
    where p.workspace_id = p_workspace and p.status = 'RECORDED'
      and p.paid_at >= v_from
      and p.paid_at < v_to
    group by p.payment_method_id
  ) x
  left join public.payment_methods pm on pm.id = x.payment_method_id;

  select coalesce(sum(t.net_amount_minor) filter (where t.type = 'INCOME'), 0),
         coalesce(sum(t.net_amount_minor) filter (where t.type = 'EXPENSE'), 0),
         coalesce(sum(t.net_amount_minor) filter (where t.type = 'REFUND'), 0),
         coalesce(sum(
           case when t.type = 'ADJUSTMENT' then
             (select coalesce(sum(e.amount_minor), 0) from public.finance_entries e where e.transaction_id = t.id)
           end), 0)
    into v_income, v_expenses, v_refund_tx, v_adjustments
  from public.finance_transactions t
  where t.workspace_id = p_workspace
    and t.status = 'ACTIVE'
    and t.occurred_on >= v_month
    and t.occurred_on < v_next;

  select coalesce(jsonb_object_agg(s.name, x.total), '{}'::jsonb) into v_by_source
  from (
    select t.source_id, sum(t.net_amount_minor) as total
    from public.finance_transactions t
    where t.workspace_id = p_workspace and t.status = 'ACTIVE' and t.type = 'INCOME'
      and t.occurred_on >= v_month and t.occurred_on < v_next
    group by t.source_id
  ) x
  join public.income_sources s on s.id = x.source_id;

  select coalesce(jsonb_object_agg(c.name, x.total), '{}'::jsonb) into v_by_category
  from (
    select t.category_id, sum(t.net_amount_minor) as total
    from public.finance_transactions t
    where t.workspace_id = p_workspace and t.status = 'ACTIVE' and t.type = 'EXPENSE'
      and t.occurred_on >= v_month and t.occurred_on < v_next
    group by t.category_id
  ) x
  join public.expense_categories c on c.id = x.category_id;

  select coalesce(jsonb_object_agg(b.name, b.balance_minor), '{}'::jsonb) into v_by_account
  from public.account_balances b
  where b.workspace_id = p_workspace;

  return jsonb_build_object(
    'month', v_month,
    'rate_minor', v_rate,
    'generated_minor', v_generated,
    'collected_minor', v_collected,
    'outstanding_minor', v_outstanding,
    'overpaid_minor', v_overpaid,
    'gross_received_minor', v_gross,
    'refunds_minor', v_refunds,
    'extras_minor', v_extras - v_extras_refunded,
    'cash_received_minor', v_gross - v_refunds,
    'total_received_minor', v_gross - v_refunds + v_extras - v_extras_refunded,
    'received_by_method', v_by_method,
    'income_minor', v_income,
    'refund_transactions_minor', v_refund_tx,
    'expenses_minor', v_expenses,
    'adjustments_minor', v_adjustments,
    'net_minor', v_income - v_refund_tx - v_expenses,
    'income_by_source', v_by_source,
    'expenses_by_category', v_by_category,
    'account_balances', v_by_account,
    'periods', v_periods
  );
end;
$$;



create function public.monthly_series(p_workspace uuid, p_from date, p_to date) returns table(month date, generated_minor bigint, collected_minor bigint, outstanding_minor bigint, overpaid_minor bigint, cash_received_minor bigint, income_minor bigint, expenses_minor bigint, net_minor bigint, week_count integer)
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  perform app.require_owner(p_workspace);

  return query
  with bounds as (
    select greatest(
      date_trunc('month', p_from::timestamp)::date,
      coalesce(
        least(
          (select min(month_key) from public.billing_periods where workspace_id = p_workspace),
          (select date_trunc('month', min(occurred_on)::timestamp)::date
             from public.finance_transactions where workspace_id = p_workspace)
        ),
        date_trunc('month', p_to::timestamp)::date
      )
    ) as start_month
  ),
  months as (
    select generate_series(
      (select start_month from bounds),
      date_trunc('month', p_to::timestamp)::date,
      interval '1 month'
    )::date as month
  ),
  -- One aggregate per installment (the `app.period_allocated` expression)
  -- instead of three SECURITY DEFINER calls per row the planner cannot inline.
  periods as (
    select bp.month_key as month,
           sum(bp.amount_due_minor)::bigint as generated,
           sum(least(al.net, bp.amount_due_minor))::bigint as collected,
           sum(greatest(bp.amount_due_minor - al.net, 0))::bigint as outstanding,
           sum(greatest(al.net - bp.amount_due_minor, 0))::bigint as overpaid,
           count(*)::integer as weeks
    from public.billing_periods bp
    cross join lateral (
      select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
      from public.payment_allocations pa
      join public.payments p on p.id = pa.payment_id
      where pa.billing_period_id = bp.id and p.status = 'RECORDED'
    ) al
    where bp.workspace_id = p_workspace and bp.voided_at is null
    group by bp.month_key
  ),
  cash as (
    select date_trunc('month', p.paid_at at time zone w.timezone)::date as month,
           sum(case when p.kind = 'PAYMENT' then p.amount_minor else -p.amount_minor end)::bigint as received
    from public.payments p
    join public.workspaces w on w.id = p.workspace_id
    where p.workspace_id = p_workspace and p.status = 'RECORDED'
    group by 1
  ),
  ledger as (
    select date_trunc('month', t.occurred_on::timestamp)::date as month,
           coalesce(sum(t.net_amount_minor) filter (where t.type = 'INCOME'), 0)::bigint as income,
           coalesce(sum(t.net_amount_minor) filter (where t.type = 'REFUND'), 0)::bigint as refunds,
           coalesce(sum(t.net_amount_minor) filter (where t.type = 'EXPENSE'), 0)::bigint as expenses
    from public.finance_transactions t
    where t.workspace_id = p_workspace and t.status = 'ACTIVE'
    group by 1
  )
  select
    m.month,
    coalesce(pe.generated, 0),
    coalesce(pe.collected, 0),
    coalesce(pe.outstanding, 0),
    coalesce(pe.overpaid, 0),
    coalesce(c.received, 0),
    coalesce(l.income, 0),
    coalesce(l.expenses, 0),
    coalesce(l.income, 0) - coalesce(l.refunds, 0) - coalesce(l.expenses, 0),
    coalesce(pe.weeks, 0)
  from months m
  left join periods pe on pe.month = m.month
  left join cash c on c.month = m.month
  left join ledger l on l.month = m.month
  order by m.month;
end;
$$;

create view public.billing_period_balances with (security_invoker='on') as
 select bp.id as billing_period_id,
    bp.workspace_id,
    bp.agreement_id,
    bp.starts_on,
    bp.ends_on,
    bp.month_key,
    bp.amount_due_minor,
    bp.currency,
    bp.voided_at,
    al.net as allocated_minor,
    greatest(((bp.amount_due_minor)::bigint - al.net), (0)::bigint) as outstanding_minor,
    app.billing_status((bp.amount_due_minor)::bigint, al.net, bp.voided_at) as status
   from (public.billing_periods bp
     cross join lateral ( select (coalesce(sum(
                case
                    when (pa.kind = 'ALLOCATION'::public.allocation_kind) then (pa.amount_minor)::bigint
                    else (- (pa.amount_minor)::bigint)
                end), (0)::numeric))::bigint as net
           from (public.payment_allocations pa
             join public.payments p on ((p.id = pa.payment_id)))
          where ((pa.billing_period_id = bp.id) and (p.status = 'RECORDED'::public.payment_status))) al);

create view public.client_agreements with (security_barrier='true') as
 select id,
    workspace_id,
    name,
    status,
    starts_on,
    ends_on,
    currency
   from public.agreements a
  where ((id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id))) and (status <> 'DRAFT'::public.agreement_status));

create view public.client_billing_periods with (security_barrier='true') as
 select bp.id,
    bp.workspace_id,
    bp.agreement_id,
    bp.starts_on,
    bp.ends_on,
    bp.month_key,
    bp.amount_due_minor,
    bp.currency,
    al.net as paid_minor,
    greatest(bp.amount_due_minor::bigint - al.net, 0::bigint) as outstanding_minor,
    app.billing_status(bp.amount_due_minor::bigint, al.net, bp.voided_at) as status,
    wr.published_version_id,
    wr.published_version_id is not null as is_published
   from public.billing_periods bp
     join public.workspaces w on w.id = bp.workspace_id
     cross join lateral ( select coalesce(sum(
                case
                    when pa.kind = 'ALLOCATION'::public.allocation_kind then pa.amount_minor::bigint
                    else - pa.amount_minor::bigint
                end), 0::numeric)::bigint as net
           from public.payment_allocations pa
             join public.payments p on p.id = pa.payment_id
          where pa.billing_period_id = bp.id and p.status = 'RECORDED'::public.payment_status) al
     left join public.weekly_reports wr on wr.billing_period_id = bp.id
  where bp.agreement_id in (select a.id from public.agreements a where app.can_read_agreement(a.id))
    and bp.voided_at is null
    and (bp.month_key <= date_trunc('month', (now() at time zone w.timezone)::date::timestamp)::date
         or wr.published_version_id is not null
         or al.net <> 0);

create view public.client_monthly_summary with (security_barrier='true') as
 select bp.workspace_id,
    bp.agreement_id,
    bp.month_key,
    sum(bp.amount_due_minor::bigint)::bigint as generated_minor,
    sum(least(al.net, bp.amount_due_minor::bigint))::bigint as paid_minor,
    sum(greatest(bp.amount_due_minor::bigint - al.net, 0::bigint))::bigint as outstanding_minor,
    sum(greatest(al.net - bp.amount_due_minor::bigint, 0::bigint))::bigint as overpaid_minor,
    count(*) as week_count
   from public.billing_periods bp
     join public.workspaces w on w.id = bp.workspace_id
     cross join lateral ( select coalesce(sum(
                case
                    when pa.kind = 'ALLOCATION'::public.allocation_kind then pa.amount_minor::bigint
                    else - pa.amount_minor::bigint
                end), 0::numeric)::bigint as net
           from public.payment_allocations pa
             join public.payments p on p.id = pa.payment_id
          where pa.billing_period_id = bp.id and p.status = 'RECORDED'::public.payment_status) al
     left join public.weekly_reports wr on wr.billing_period_id = bp.id
  where bp.agreement_id in (select a.id from public.agreements a where app.can_read_agreement(a.id))
    and bp.voided_at is null
    and (bp.month_key <= date_trunc('month', (now() at time zone w.timezone)::date::timestamp)::date
         or wr.published_version_id is not null
         or al.net <> 0)
  group by bp.workspace_id, bp.agreement_id, bp.month_key;

create view public.monthly_obligations with (security_barrier='true') as
 select bp.workspace_id,
    bp.agreement_id,
    bp.month_key,
    sum(bp.amount_due_minor::bigint)::bigint as amount_due_minor,
    sum(least(al.net, bp.amount_due_minor::bigint))::bigint as paid_minor,
    sum(greatest(bp.amount_due_minor::bigint - al.net, 0::bigint))::bigint as outstanding_minor,
    sum(greatest(al.net - bp.amount_due_minor::bigint, 0::bigint))::bigint as overpaid_minor,
    count(*)::integer as installment_count,
    app.billing_status(sum(bp.amount_due_minor::bigint)::bigint, sum(least(al.net, bp.amount_due_minor::bigint))::bigint, null::timestamptz) as status
   from public.billing_periods bp
     join public.workspaces w on w.id = bp.workspace_id
     cross join lateral ( select coalesce(sum(
                case
                    when pa.kind = 'ALLOCATION'::public.allocation_kind then pa.amount_minor::bigint
                    else - pa.amount_minor::bigint
                end), 0::numeric)::bigint as net
           from public.payment_allocations pa
             join public.payments p on p.id = pa.payment_id
          where pa.billing_period_id = bp.id and p.status = 'RECORDED'::public.payment_status) al
  where bp.agreement_id in (select a.id from public.agreements a where app.can_read_agreement(a.id))
    and bp.voided_at is null
    and (app.is_owner(bp.workspace_id)
         or bp.month_key <= date_trunc('month', (now() at time zone w.timezone)::date::timestamp)::date
         or al.net <> 0)
  group by bp.workspace_id, bp.agreement_id, bp.month_key;

create view public.client_payment_attachments with (security_barrier='true') as
 select l.entity_id as payment_id,
    av.id as attachment_version_id,
    a.id as attachment_id,
    av.original_filename,
    av.mime_type,
    av.size_bytes,
    av.width,
    av.height
   from (((public.attachment_links l
     join public.attachments a on ((a.id = l.attachment_id)))
     join public.attachment_versions av on ((av.id = a.current_version_id)))
     join public.payments p on ((p.id = l.entity_id)))
  where ((l.entity_type = 'PAYMENT'::public.attachment_entity) and l.shared_with_client and (a.deleted_at is null) and (a.archived_at is null) and (av.deleted_at is null) and (p.agreement_id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id))));

create view public.client_payment_confirmations with (security_barrier='true') as
 select c.id,
    c.payment_id,
    c.confirmed_at,
    c.statement_version,
    c.statement_text,
    c.base_amount_minor,
    c.extra_minor,
    c.total_minor,
    r.id as request_id,
    r.revoked_at as request_revoked_at,
    r.payment_amount_minor,
    r.payment_method_display,
    r.payment_paid_at,
    app.confirmation_matches_allocations(r.id) as matches_allocations
   from (public.payment_confirmations c
     join public.payment_confirmation_requests r on ((r.id = c.request_id)))
  where (app.is_owner(c.workspace_id) or (c.client_user_id = auth.uid()));

create view public.client_payment_history with (security_barrier='true') as
 select p.id,
    p.workspace_id,
    p.agreement_id,
    p.amount_minor,
    p.extra_minor,
    p.currency,
    p.paid_at,
    p.status,
    p.historical,
    p.date_precision,
    p.month_total,
    pm.code as method_code,
    pm.name as method_name,
    coalesce(app.payment_refunded(p.id), (0)::bigint) as refunded_minor,
    coalesce(app.payment_extra_refunded(p.id), (0)::bigint) as extra_refunded_minor,
    coalesce(app.payment_allocated(p.id), (0)::bigint) as allocated_minor,
    ( select r.id
           from public.payment_confirmation_requests r
          where ((r.payment_id = p.id) and (r.revoked_at is null) and (r.expires_at >= now()) and (not (exists ( select 1
                   from public.payment_confirmations c
                  where (c.request_id = r.id)))))
          order by r.created_at desc
         limit 1) as open_request_id,
    ( select c.confirmed_at
           from (public.payment_confirmations c
             join public.payment_confirmation_requests r on ((r.id = c.request_id)))
          where ((c.payment_id = p.id) and (r.revoked_at is null))
          order by c.confirmed_at desc
         limit 1) as confirmed_at
   from (public.payments p
     left join public.payment_methods pm on ((pm.id = p.payment_method_id)))
  where ((p.agreement_id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id))) and (p.kind = 'PAYMENT'::public.payment_kind));

create view public.client_payment_refunds with (security_barrier='true') as
 select id,
    parent_payment_id as payment_id,
    amount_minor,
    extra_minor,
    paid_at as refunded_at,
    status
   from public.payments r
  where ((agreement_id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id))) and (kind = 'REFUND'::public.payment_kind) and (parent_payment_id is not null));

create view public.client_payment_weeks with (security_barrier='true') as
 select pa.payment_id,
    bp.id as billing_period_id,
    bp.starts_on,
    bp.ends_on,
    bp.amount_due_minor,
    (sum(
        case
            when (pa.kind = 'ALLOCATION'::public.allocation_kind) then (pa.amount_minor)::bigint
            else (- (pa.amount_minor)::bigint)
        end))::bigint as allocated_minor
   from (public.payment_allocations pa
     join public.billing_periods bp on ((bp.id = pa.billing_period_id)))
  where (bp.agreement_id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id)))
  group by pa.payment_id, bp.id, bp.starts_on, bp.ends_on, bp.amount_due_minor
 having (sum(
        case
            when (pa.kind = 'ALLOCATION'::public.allocation_kind) then (pa.amount_minor)::bigint
            else (- (pa.amount_minor)::bigint)
        end) <> (0)::numeric);

create view public.client_payments with (security_barrier='true') as
 select p.id,
    p.workspace_id,
    p.agreement_id,
    p.kind,
    p.amount_minor,
    p.extra_minor,
    p.currency,
    p.paid_at,
    pm.name as payment_method,
    p.status,
    p.historical,
    p.date_precision,
    p.month_total
   from (public.payments p
     left join public.payment_methods pm on ((pm.id = p.payment_method_id)))
  where ((p.agreement_id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id))) and (p.status = 'RECORDED'::public.payment_status));

create view public.client_publication_blocks with (security_barrier='true') as
 select b.id,
    b.workspace_id,
    b.version_id,
    b."position",
    b.type,
    b.content,
    b.attachment_version_id
   from (((public.weekly_report_version_blocks b
     join public.weekly_report_versions v on ((v.id = b.version_id)))
     join public.weekly_reports wr on ((wr.id = v.report_id)))
     join public.billing_periods bp on ((bp.id = wr.billing_period_id)))
  where ((bp.agreement_id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id))) and (v.status = 'PUBLISHED'::public.publication_status) and (wr.published_version_id = v.id));

create view public.client_shared_attachments with (security_barrier='true') as
 select distinct av.id as attachment_version_id,
    av.workspace_id,
    av.attachment_id,
    av.original_filename,
    av.mime_type,
    av.size_bytes,
    av.width,
    av.height
   from (((((public.attachment_versions av
     join public.attachments at2 on ((at2.id = av.attachment_id)))
     join public.weekly_report_version_blocks b on ((b.attachment_version_id = av.id)))
     join public.weekly_report_versions v on ((v.id = b.version_id)))
     join public.weekly_reports wr on ((wr.id = v.report_id)))
     join public.billing_periods bp on ((bp.id = wr.billing_period_id)))
  where ((bp.agreement_id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id))) and (at2.visibility = 'SHARED'::public.attachment_visibility) and (at2.deleted_at is null) and (v.status = 'PUBLISHED'::public.publication_status) and (wr.published_version_id = v.id));

create view public.client_weekly_publications with (security_barrier='true') as
 select v.id as version_id,
    v.workspace_id,
    v.report_id,
    wr.billing_period_id,
    bp.starts_on,
    bp.ends_on,
    bp.month_key,
    v.version_number,
    v.title_snapshot as title,
    v.published_at
   from ((public.weekly_report_versions v
     join public.weekly_reports wr on ((wr.id = v.report_id)))
     join public.billing_periods bp on ((bp.id = wr.billing_period_id)))
  where ((bp.agreement_id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id))) and (v.status = 'PUBLISHED'::public.publication_status) and (wr.published_version_id = v.id));

create view public.confirmed_billing_periods with (security_barrier='true') as
 select distinct l.billing_period_id,
    l.workspace_id,
    c.confirmed_at
   from ((public.payment_confirmation_request_lines l
     join public.payment_confirmations c on ((c.request_id = l.request_id)))
     join public.billing_periods bp on ((bp.id = l.billing_period_id)))
  where (bp.agreement_id in (select ra.id from public.agreements ra where app.can_read_agreement(ra.id)));

create view public.expense_funding_breakdown with (security_invoker='on') as
 select sa.consumer_transaction_id as transaction_id,
    sa.workspace_id,
    l.source_id,
    (sum(
        case
            when (sa.kind = 'CONSUMPTION'::public.funding_allocation_kind) then (sa.amount_minor)::bigint
            else (- (sa.amount_minor)::bigint)
        end))::bigint as amount_minor
   from (public.source_allocations sa
     join public.funding_lots l on ((l.id = sa.lot_id)))
  group by sa.consumer_transaction_id, sa.workspace_id, l.source_id
 having (sum(
        case
            when (sa.kind = 'CONSUMPTION'::public.funding_allocation_kind) then (sa.amount_minor)::bigint
            else (- (sa.amount_minor)::bigint)
        end) <> (0)::numeric);

create view public.funding_lot_balances with (security_invoker='on') as
 select id as lot_id,
    workspace_id,
    account_id,
    source_id,
    lot_date,
    amount_minor,
    app.lot_consumed(id) as consumed_minor,
    ((amount_minor)::bigint - app.lot_consumed(id)) as remaining_minor,
    status
   from public.funding_lots l;

create view public.payment_balances with (security_invoker='on') as
 select id as payment_id,
    workspace_id,
    agreement_id,
    amount_minor,
    extra_minor,
    currency,
    status,
    kind,
    historical,
    app.payment_allocated(id) as allocated_minor,
    app.payment_refunded(id) as refunded_minor,
    app.payment_extra_refunded(id) as extra_refunded_minor,
    app.payment_available(id) as unallocated_minor
   from public.payments p;

create view public.payment_extras with (security_invoker='on') as
 select p.id as payment_id,
    p.workspace_id,
    p.agreement_id,
    p.paid_at,
    p.status,
    p.amount_minor as base_amount_minor,
    p.extra_minor,
    (p.amount_minor::bigint + p.extra_minor::bigint) as total_minor,
    app.payment_extra_refunded(p.id) as extra_refunded_minor,
    pm.name as payment_method,
    pm.code as method_code,
    c.confirmed_at,
    c.id as confirmation_id,
    ( select coalesce(jsonb_agg(jsonb_build_object('billing_period_id', bp.id, 'starts_on', bp.starts_on, 'ends_on', bp.ends_on, 'allocated_minor', x.net) order by bp.starts_on), '[]'::jsonb)
        from ( select pa.billing_period_id, sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor::bigint else -pa.amount_minor::bigint end) as net
                 from public.payment_allocations pa where pa.payment_id = p.id group by pa.billing_period_id having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor::bigint else -pa.amount_minor::bigint end) > 0 ) x
        join public.billing_periods bp on bp.id = x.billing_period_id ) as periods
   from public.payments p
   left join public.payment_methods pm on pm.id = p.payment_method_id
   left join lateral ( select c.id, c.confirmed_at from public.payment_confirmations c where c.payment_id = p.id order by c.confirmed_at desc limit 1 ) c on true
  where p.kind = 'PAYMENT' and p.extra_minor > 0;

create view public.source_available_funds with (security_invoker='on') as
 select workspace_id,
    account_id,
    source_id,
    (sum(((amount_minor)::bigint - app.lot_consumed(id))))::bigint as remaining_minor
   from public.funding_lots l
  where (status = 'ACTIVE'::public.funding_lot_status)
  group by workspace_id, account_id, source_id
 having (sum(((amount_minor)::bigint - app.lot_consumed(id))) <> (0)::numeric);

create view public.account_balances with (security_invoker='on') as
 select a.id as account_id,
    a.workspace_id,
    a.name,
    a.type,
    a.currency,
    a.active,
    a.archived_at,
    (coalesce(sum((e.amount_minor)::bigint) filter (where (t.status = 'ACTIVE'::public.transaction_status)), (0)::numeric))::bigint as balance_minor
   from ((public.accounts a
     left join public.finance_entries e on ((e.account_id = a.id)))
     left join public.finance_transactions t on ((t.id = e.transaction_id)))
  group by a.id;
