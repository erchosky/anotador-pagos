-- 0056 · The schema, consolidated
--
-- `supabase/migrations/0001`–`0054` became `supabase/schema/` (eleven files by
-- domain, the whole database as it is today: supabase/SCHEMA.md). A database
-- that already exists reaches the same state with this migration. Nothing
-- here touches a row of data: two indexes for the last two unindexed foreign
-- keys, one redundant index gone, two dead functions gone, one policy that
-- re-evaluated `auth.uid()` per row, service_role's grants on the views 0054
-- recreated, and two summary functions that answer the same figures with one
-- aggregate per installment instead of three or four calls per row
-- (docs/SQL_PERFORMANCE.md). Every change was proven on the legacy chain:
-- legacy + 0055 + 0056 == supabase/schema, object by object (pnpm db:compare)
-- and cent by cent (pnpm db:golden).

-- 1 · Indexes: every foreign key is covered; nothing is covered twice ---------------
create index if not exists push_subscriptions_workspace_id_fk on public.push_subscriptions using btree (workspace_id);
create index if not exists storage_uploads_workspace_id_fk on public.storage_uploads using btree (workspace_id);
-- (attachment_id, version_number desc) is the unique (attachment_id, version_number) read backwards.
drop index if exists public.attachment_versions_lookup;

-- 2 · Dead code -------------------------------------------------------------------------
-- 0054's grid never reads it; the expectations job has been a no-op since 0038.
drop function if exists app.is_installment_start(date);
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobname) from cron.job where jobname = 'create_income_expectations';
  end if;
end $$;
drop function if exists public.create_income_expectations();

-- 3 · One membership check per statement, not per row -------------------------------
drop policy if exists job_runs_owner_read on public.job_runs;
create policy job_runs_owner_read on public.job_runs for select to authenticated using ((cardinality(app.owner_workspaces()) > 0));

-- 4 · The views 0054 recreated: service_role reads and maintains them like every other one
grant all on public.client_payment_confirmations, public.client_payment_history, public.client_payment_refunds,
  public.client_payments, public.payment_balances, public.monthly_obligations, public.payment_extras to service_role;

-- 5 · Same figures, one aggregate per installment ----------------------------------------
create or replace function public.monthly_series(p_workspace uuid, p_from date, p_to date) returns table(month date, generated_minor bigint, collected_minor bigint, outstanding_minor bigint, overpaid_minor bigint, cash_received_minor bigint, income_minor bigint, expenses_minor bigint, net_minor bigint, week_count integer)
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

create or replace function public.agreement_health(p_workspace uuid) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_result jsonb;
begin
  perform app.require_owner(p_workspace);

  -- One aggregate per installment (the `app.period_allocated` expression),
  -- reused by every figure below, instead of four calls per row.
  with weeks as (
    select bp.id, bp.ends_on, bp.amount_due_minor, al.net as allocated
    from public.billing_periods bp
    cross join lateral (
      select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
      from public.payment_allocations pa
      join public.payments p on p.id = pa.payment_id
      where pa.billing_period_id = bp.id and p.status = 'RECORDED'
    ) al
    where bp.workspace_id = p_workspace and bp.voided_at is null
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

revoke all on function public.monthly_series(uuid, date, date), public.agreement_health(uuid) from public, anon;
grant execute on function public.monthly_series(uuid, date, date), public.agreement_health(uuid) to authenticated, service_role;

-- 6 · The schema version ----------------------------------------------------------------------
create or replace function app.schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select 'v1.3-2026-09-18';
$$;
