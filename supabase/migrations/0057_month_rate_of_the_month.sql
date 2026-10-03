-- 0057 · The month's rate is the rate of the month's agreement
--
-- `month_summary` looked the rate up across every agreement of the workspace
-- ordered by start date, so an earlier, paused agreement lent its rate to the
-- figure the home screen labels «Acuerdo mensual». Only the informative
-- `rate_minor` field changes: every amount in the summary comes from the
-- installments themselves and is untouched. The rate is now the one of the
-- agreement whose installments the month holds, or, before any exist, of the
-- newest agreement that is not ended.

create or replace function public.month_summary(p_workspace uuid, p_month date) returns jsonb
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

revoke all on function public.month_summary(uuid, date) from public, anon;
grant execute on function public.month_summary(uuid, date) to authenticated, service_role;

create or replace function app.schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select 'v1.4-2026-09-18';
$$;
