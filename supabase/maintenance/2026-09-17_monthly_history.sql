-- The monthly obligation, applied to production's real history (0054).
--
-- Before this script production held: six historical payments (July 2026
-- 150 € PayPal + 150 € cash; August 2026 75 € PayPal + 75 € cash + 100 € cash
-- + 50 € PayPal) that covered no period, one 75 €-per-period rate from
-- 1 September, and September's seven-day periods. The trial data was already
-- removed on 2026-09-17 (archive/2026-09-17_reset_to_september.sql).
--
-- After it: the agreement starts on 1 July 2026 at 300 € per month, every
-- month from July to the current one has its four installments (1–7, 8–14,
-- 15–21, 22–end), the six historical payments are applied to July's and
-- August's installments — so both months read 300 € due / 300 € paid /
-- 0 € pending with real payments, real ledger rows and real allocations —
-- and September owes 300 € in four installments of 75 €, paid only by what
-- has actually been recorded.
--
-- Nothing is deleted except an installment row that is off the monthly grid
-- and carries no money (there should be none). Any deviation raises and
-- rolls the whole thing back. Running it twice changes nothing the second
-- time and writes no audit row.
--
-- Run as the service role / postgres, after 0054, inside one transaction:
--   begin; \i 2026-09-17_monthly_history.sql  … inspect … commit;

do $$
declare
  c_start constant date := '2026-07-01';
  c_rate constant bigint := 30000;
  v_ws uuid;
  v_agreement uuid;
  v_owner uuid;
  v_tz text;
  v_today date;
  v_n integer;
  v_july bigint;
  v_august bigint;
  v_rate_changed boolean := false;
  v_periods_removed integer := 0;
  v_periods_created integer := 0;
  v_settled jsonb;
  v_before jsonb;
  v_after jsonb;
  v_rec record;
begin
  -- 0 · One workspace, one agreement, one OWNER, the six historical payments present.
  select count(*) into v_n from public.workspaces;
  if v_n <> 1 then raise exception 'monthly: expected one workspace, found %', v_n; end if;
  select w.id, w.timezone, (now() at time zone w.timezone)::date into v_ws, v_tz, v_today from public.workspaces w;
  select a.id into v_agreement from public.agreements a where a.workspace_id = v_ws order by a.starts_on limit 1 for update;
  if v_agreement is null then raise exception 'monthly: no agreement'; end if;
  select m.user_id into v_owner from public.memberships m where m.workspace_id = v_ws and m.role = 'OWNER' and m.status = 'ACTIVE' limit 1;
  if v_owner is null then raise exception 'monthly: no OWNER'; end if;

  select coalesce(sum(amount_minor) filter (where (paid_at at time zone v_tz)::date between '2026-07-01' and '2026-07-31'), 0),
         coalesce(sum(amount_minor) filter (where (paid_at at time zone v_tz)::date between '2026-08-01' and '2026-08-31'), 0)
    into v_july, v_august
  from public.payments where workspace_id = v_ws and historical and status = 'RECORDED' and kind = 'PAYMENT';
  if v_july <> 30000 or v_august <> 30000 then
    raise exception 'monthly: historical money is not 300 € / 300 € (found % / %); nothing done', v_july, v_august;
  end if;
  if (select count(*) from public.payments where workspace_id = v_ws and historical and reference in
        ('HIST-2026-07-PAYPAL','HIST-2026-07-CASH','HIST-2026-08-PAYPAL-75','HIST-2026-08-CASH-75','HIST-2026-08-CASH-100','HIST-2026-08-PAYPAL-50')) <> 6 then
    raise exception 'monthly: the six historical references are not all present; nothing done';
  end if;

  -- What must not change: every non-historical payment and the ledger's money.
  select jsonb_build_object(
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'amount', amount_minor, 'extra', extra_minor, 'status', status) order by id) , '[]') from public.payments where workspace_id = v_ws and not historical),
    'ledger', (select coalesce(sum(net_amount_minor), 0) from public.finance_transactions where workspace_id = v_ws and status = 'ACTIVE' and type = 'INCOME'),
    'balances', (select jsonb_object_agg(name, balance_minor) from public.account_balances where workspace_id = v_ws)
  ) into v_before;

  -- 1 · The agreement starts with July; the single rate is the monthly amount from July.
  update public.agreements set starts_on = c_start, status = 'ACTIVE'
   where id = v_agreement and (starts_on <> c_start or status <> 'ACTIVE');
  select count(*) into v_n from public.agreement_rates where agreement_id = v_agreement;
  if v_n <> 1 then
    raise exception 'monthly: expected exactly one rate row, found % — decide by hand', v_n;
  end if;
  for v_rec in select * from public.agreement_rates where agreement_id = v_agreement for update loop
    if v_rec.amount_minor <> c_rate or v_rec.effective_from <> c_start or v_rec.effective_until is not null then
      update public.agreement_rates set amount_minor = c_rate, effective_from = c_start, effective_until = null where id = v_rec.id;
      v_rate_changed := true;
    end if;
  end loop;

  -- 2 · Rows off the monthly grid go, but only if they hold no money.
  if exists (
    select 1 from public.billing_periods bp
    where bp.workspace_id = v_ws and bp.voided_at is null
      and (bp.starts_on, bp.ends_on) not in (select i.starts_on, i.ends_on from app.installment_of(bp.starts_on) i)
      and exists (select 1 from public.payment_allocations pa where pa.billing_period_id = bp.id)
  ) then
    raise exception 'monthly: a period off the monthly grid holds allocations — decide by hand';
  end if;
  with gone as (
    delete from public.billing_periods bp
    where bp.workspace_id = v_ws
      and (bp.starts_on, bp.ends_on) not in (select i.starts_on, i.ends_on from app.installment_of(bp.starts_on) i)
      and not exists (select 1 from public.payment_allocations pa where pa.billing_period_id = bp.id)
      and not exists (select 1 from public.weekly_reports wr where wr.billing_period_id = bp.id)
    returning 1
  ) select count(*) into v_periods_removed from gone;
  -- An installment priced under the old per-period rate keeps its 7 500 only if it is the split of 30 000.
  update public.billing_periods bp
     set amount_due_minor = app.installment_amount(c_rate, app.installment_index(bp.starts_on))
   where bp.workspace_id = v_ws and bp.voided_at is null
     and bp.amount_due_minor <> app.installment_amount(c_rate, app.installment_index(bp.starts_on))
     and not exists (select 1 from public.payment_allocations pa where pa.billing_period_id = bp.id);

  -- 3 · As the OWNER: every month from July to today gets its four installments; the history settles July and August.
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_periods_created := public.ensure_billing_periods(v_ws, v_today);
  v_settled := public.settle_history(v_agreement, '2026-08-31');
  perform set_config('request.jwt.claims', '', true);

  -- 4 · Checks. Any failure rolls everything back.
  if exists (select 1 from public.billing_periods bp where bp.workspace_id = v_ws and bp.voided_at is null
             and (bp.starts_on, bp.ends_on) not in (select i.starts_on, i.ends_on from app.installment_of(bp.starts_on) i)) then
    raise exception 'check: a period off the monthly grid';
  end if;
  if exists (select 1 from public.billing_periods where workspace_id = v_ws and starts_on < c_start) then raise exception 'check: a period before July'; end if;
  for v_rec in
    select bp.month_key, count(*) as n, sum(bp.amount_due_minor) as due, sum(app.period_allocated(bp.id)) as paid
    from public.billing_periods bp where bp.workspace_id = v_ws and bp.voided_at is null group by bp.month_key order by bp.month_key
  loop
    if v_rec.n <> 4 or v_rec.due <> c_rate then
      raise exception 'check: % has % installments owing % (expected 4 owing %)', v_rec.month_key, v_rec.n, v_rec.due, c_rate;
    end if;
    if v_rec.month_key in ('2026-07-01', '2026-08-01') and v_rec.paid <> c_rate then
      raise exception 'check: % is paid % of %', v_rec.month_key, v_rec.paid, c_rate;
    end if;
  end loop;
  if (select count(*) from public.billing_periods where workspace_id = v_ws and month_key = '2026-09-01' and voided_at is null) <> 4 then
    raise exception 'check: September does not have four installments';
  end if;
  if exists (select 1 from public.billing_periods where workspace_id = v_ws and starts_on = '2026-08-31') then raise exception 'check: 31 Aug – 6 Sep exists'; end if;
  if (select coalesce(sum(p.amount_minor - app.payment_allocated(p.id)), 0) from public.payments p where p.workspace_id = v_ws and p.historical and p.status = 'RECORDED' and p.kind = 'PAYMENT') <> 0 then
    raise exception 'check: historical money left unapplied';
  end if;
  if exists (select 1 from public.payments where workspace_id = v_ws and amount_minor = 500000) then raise exception 'check: the 5.000 € payment exists'; end if;

  select jsonb_build_object(
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'amount', amount_minor, 'extra', extra_minor, 'status', status) order by id) , '[]') from public.payments where workspace_id = v_ws and not historical),
    'ledger', (select coalesce(sum(net_amount_minor), 0) from public.finance_transactions where workspace_id = v_ws and status = 'ACTIVE' and type = 'INCOME'),
    'balances', (select jsonb_object_agg(name, balance_minor) from public.account_balances where workspace_id = v_ws)
  ) into v_after;
  if v_after <> v_before then
    raise exception 'check: non-historical payments, ledger or balances changed: % -> %', v_before, v_after;
  end if;
  if exists (select 1 from public.funding_lots l where l.workspace_id = v_ws and app.lot_consumed(l.id) > l.amount_minor) then raise exception 'check: a lot is over-consumed'; end if;

  -- A second run finds nothing to do and writes nothing.
  if v_rate_changed or v_periods_removed > 0 or v_periods_created > 0 or (v_settled ->> 'applied_minor')::bigint > 0 then
    perform app.log_audit(
      v_ws, 'data.monthly_obligation', 'workspace', v_ws,
      'Acuerdo mensual de 300 € desde julio de 2026 en cuatro cuotas; histórico de julio y agosto aplicado (300 € + 300 €)',
      jsonb_build_object('start', c_start, 'rate_minor', c_rate, 'rate_changed', v_rate_changed,
                         'periods_removed', v_periods_removed, 'periods_created', v_periods_created,
                         'history_applied_minor', (v_settled ->> 'applied_minor')::bigint,
                         'installments_after', (select count(*) from public.billing_periods where workspace_id = v_ws and voided_at is null)),
      'SYSTEM'
    );
  end if;

  raise notice 'monthly obligation done: rate_changed=% removed=% created=% settled=%', v_rate_changed, v_periods_removed, v_periods_created, v_settled ->> 'applied_minor';
end $$;
