-- ARCHIVED · applied to production on 2026-09-17 under migration 0053 (seven-day periods anchored on
-- 1 September). Superseded the same day by 0054 and `2026-09-17_monthly_history.sql`; do not run again.

-- Reset of the trial data before the operational start on 1 September 2026.
--
-- What stays: users, auth, profiles, memberships, the workspace, accounts,
-- payment methods, categories, sources, settings, push subscriptions, and the
-- six historical payments of July and August 2026 (300 € + 300 €) with their
-- ledger entries — real money received before the first period, never
-- allocated to a week and never credit.
--
-- What goes: every non-historical payment (the 5.000 € trial, the 75 € trial
-- and any other) with its allocations, ledger mirror, confirmation request,
-- lines, confirmation and signature ticket; every billing period (they were
-- calendar weeks from 6 July; the grid now starts on 1 September) with its
-- allocations and weekly reports; the audit lines, notifications and
-- idempotency keys that refer to any of that.
--
-- Then: the agreement is anchored on 2026-09-01, the rate is dated from the
-- anchor, and the periods that have started are materialised. Every step is
-- checked before and after; any failed check aborts the whole transaction.
-- Running it twice is harmless: the second run finds nothing to remove and
-- the checks still hold.
--
-- Run as the service role / postgres, inside one transaction:
--   begin; \i 2026-09-17_reset_to_september.sql  … inspect … commit;

do $$
declare
  c_anchor constant date := '2026-09-01';
  c_rate constant bigint := 7500;
  v_ws uuid;
  v_agreement uuid;
  v_tz text;
  v_today date;
  v_payments uuid[];
  v_requests uuid[];
  v_confirmations uuid[];
  v_periods uuid[];
  v_reports uuid[];
  v_transactions uuid[];
  v_n integer;
  v_july bigint;
  v_august bigint;
  v_summary jsonb := '{}'::jsonb;
begin
  -- 0 · One workspace, one agreement, the six historical payments present.
  select count(*) into v_n from public.workspaces;
  if v_n <> 1 then raise exception 'reset: expected one workspace, found %', v_n; end if;
  select w.id, w.timezone, (now() at time zone w.timezone)::date into v_ws, v_tz, v_today from public.workspaces w;
  select a.id into v_agreement from public.agreements a where a.workspace_id = v_ws order by a.starts_on limit 1;
  if v_agreement is null then raise exception 'reset: no agreement'; end if;

  select coalesce(sum(amount_minor) filter (where (paid_at at time zone v_tz)::date between '2026-07-01' and '2026-07-31'), 0),
         coalesce(sum(amount_minor) filter (where (paid_at at time zone v_tz)::date between '2026-08-01' and '2026-08-31'), 0)
    into v_july, v_august
  from public.payments where workspace_id = v_ws and historical and status = 'RECORDED' and kind = 'PAYMENT';
  if v_july <> 30000 or v_august <> 30000 then
    raise exception 'reset: historical money is not 300 € / 300 € (found % / %); nothing done', v_july, v_august;
  end if;
  if (select count(*) from public.payments where workspace_id = v_ws and historical and reference in
        ('HIST-2026-07-PAYPAL','HIST-2026-07-CASH','HIST-2026-08-PAYPAL-75','HIST-2026-08-CASH-75','HIST-2026-08-CASH-100','HIST-2026-08-PAYPAL-50')) <> 6 then
    raise exception 'reset: the six historical references are not all present; nothing done';
  end if;

  -- 1 · The sets to remove.
  select coalesce(array_agg(id), '{}') into v_payments from public.payments where workspace_id = v_ws and not historical;
  select coalesce(array_agg(id), '{}') into v_requests from public.payment_confirmation_requests where workspace_id = v_ws;
  select coalesce(array_agg(id), '{}') into v_confirmations from public.payment_confirmations where workspace_id = v_ws;
  select coalesce(array_agg(id), '{}') into v_periods from public.billing_periods where workspace_id = v_ws;
  select coalesce(array_agg(id), '{}') into v_reports from public.weekly_reports where workspace_id = v_ws;
  -- Ledger rows of the trial payments, their refunds, and any reversal of those.
  select coalesce(array_agg(t.id), '{}') into v_transactions
  from public.finance_transactions t
  where t.workspace_id = v_ws
    and (t.payment_id = any(v_payments)
         or t.payment_id in (select id from public.payments where parent_payment_id = any(v_payments))
         or t.reverses_transaction_id in (select id from public.finance_transactions where payment_id = any(v_payments)));
  if exists (select 1 from public.payment_confirmations where workspace_id = v_ws and payment_id <> all(v_payments)) then
    raise exception 'reset: a confirmation belongs to a historical payment; nothing done';
  end if;
  if exists (select 1 from public.source_allocations sa join public.funding_lots l on l.id = sa.lot_id
             where l.origin_transaction_id = any(v_transactions) and sa.consumer_transaction_id <> all(v_transactions)) then
    raise exception 'reset: a kept expense was funded by a trial income; nothing done';
  end if;

  -- Periods count as removed only when they are off the new grid (a re-run rebuilds the same ones).
  select count(*) into v_n from public.billing_periods bp
  where bp.workspace_id = v_ws and (bp.starts_on < c_anchor or (bp.starts_on - c_anchor) % 7 <> 0);
  v_summary := jsonb_build_object('payments', cardinality(v_payments), 'requests', cardinality(v_requests), 'confirmations', cardinality(v_confirmations),
                                  'periods', v_n, 'reports', cardinality(v_reports), 'transactions', cardinality(v_transactions));

  -- 2 · Evidence first (immutability triggers guard UPDATE/DELETE: lift them for this transaction only).
  alter table public.payment_confirmations disable trigger payment_confirmations_immutable;
  alter table public.payment_confirmation_request_lines disable trigger payment_confirmation_request_lines_immutable;
  alter table public.weekly_report_version_blocks disable trigger weekly_report_version_blocks_immutable;
  alter table public.weekly_report_versions disable trigger weekly_report_versions_immutable;
  alter table public.audit_events disable trigger audit_events_append_only;

  delete from public.payment_confirmations where id = any(v_confirmations);
  delete from public.payment_confirmation_request_lines where request_id = any(v_requests);
  delete from public.payment_confirmation_requests where id = any(v_requests);
  delete from public.storage_uploads where workspace_id = v_ws and purpose = 'SIGNATURE';

  -- 3 · Weekly reports of the old weeks, then every allocation and every week.
  delete from public.reactions where workspace_id = v_ws and subject_id in (select id from public.weekly_report_versions where report_id = any(v_reports));
  delete from public.comments where workspace_id = v_ws and subject_id in (select id from public.weekly_report_versions where report_id = any(v_reports));
  delete from public.weekly_report_version_blocks where version_id in (select id from public.weekly_report_versions where report_id = any(v_reports));
  update public.weekly_reports set published_version_id = null where id = any(v_reports);
  delete from public.weekly_report_versions where report_id = any(v_reports);
  delete from public.weekly_report_blocks where report_id = any(v_reports);
  delete from public.weekly_reports where id = any(v_reports);
  delete from public.payment_allocations where workspace_id = v_ws;
  delete from public.billing_periods where workspace_id = v_ws;

  -- 4 · Trial payments and their ledger (entries, lots and source allocations cascade from the transaction).
  delete from public.finance_transactions where id = any(v_transactions);
  delete from public.payments where parent_payment_id = any(v_payments);
  delete from public.payments where id = any(v_payments);

  -- 5 · Traces: audit lines and notifications about what no longer exists, and the dedupe cache.
  delete from public.notifications where workspace_id = v_ws
    and (entity_id = any(v_payments) or entity_id = any(v_requests) or entity_id = any(v_confirmations) or entity_id = any(v_periods)
         or entity_id in (select id from public.weekly_report_versions) or type::text like 'WEEK_%' or type::text like 'PAYMENT_%');
  delete from public.audit_events where workspace_id = v_ws
    and (entity_id = any(v_payments) or entity_id = any(v_requests) or entity_id = any(v_confirmations) or entity_id = any(v_periods) or entity_id = any(v_reports)
         or entity_id = any(v_transactions)
         or event_type in ('period.generated', 'history.settled', 'payment.reallocated', 'weekly_report.published', 'weekly_report.withdrawn'));
  delete from public.idempotency_keys where workspace_id = v_ws;

  alter table public.payment_confirmations enable trigger payment_confirmations_immutable;
  alter table public.payment_confirmation_request_lines enable trigger payment_confirmation_request_lines_immutable;
  alter table public.weekly_report_version_blocks enable trigger weekly_report_version_blocks_immutable;
  alter table public.weekly_report_versions enable trigger weekly_report_versions_immutable;

  -- 6 · The grid: anchored on 1 September, one rate from the anchor, periods up to today.
  update public.agreements set starts_on = c_anchor, status = 'ACTIVE' where id = v_agreement;
  delete from public.agreement_rates where agreement_id = v_agreement;
  insert into public.agreement_rates (workspace_id, agreement_id, amount_minor, effective_from, effective_until)
  values (v_ws, v_agreement, c_rate, c_anchor, null);
  perform public.ensure_billing_periods(v_ws, v_today);

  -- 7 · Checks. Any failure rolls everything back.
  if exists (select 1 from public.payments where workspace_id = v_ws and not historical) then raise exception 'check: a non-historical payment survived'; end if;
  if exists (select 1 from public.payments where workspace_id = v_ws and amount_minor = 500000) then raise exception 'check: the 5.000 € payment survived'; end if;
  if exists (select 1 from public.payment_allocations where workspace_id = v_ws) then raise exception 'check: allocations survived'; end if;
  if exists (select 1 from public.payment_confirmation_requests where workspace_id = v_ws) or exists (select 1 from public.payment_confirmations where workspace_id = v_ws) then raise exception 'check: confirmations survived'; end if;
  if exists (select 1 from public.billing_periods where workspace_id = v_ws and starts_on < c_anchor) then raise exception 'check: a period before the anchor exists'; end if;
  if exists (select 1 from public.billing_periods bp where workspace_id = v_ws and not app.is_period_start(bp.agreement_id, bp.starts_on)) then raise exception 'check: a period off the grid'; end if;
  if not exists (select 1 from public.billing_periods where workspace_id = v_ws and starts_on = c_anchor and ends_on = c_anchor + 6 and amount_due_minor = c_rate and status = 'PENDING') then
    raise exception 'check: 1–7 September is not a pending 75 € period';
  end if;
  if exists (select 1 from public.billing_periods where workspace_id = v_ws and starts_on = '2026-08-31') then raise exception 'check: 31 Aug – 6 Sep exists'; end if;
  select coalesce(sum(amount_minor) filter (where (paid_at at time zone v_tz)::date between '2026-07-01' and '2026-07-31'), 0),
         coalesce(sum(amount_minor) filter (where (paid_at at time zone v_tz)::date between '2026-08-01' and '2026-08-31'), 0)
    into v_july, v_august
  from public.payments where workspace_id = v_ws and status = 'RECORDED' and kind = 'PAYMENT';
  if v_july <> 30000 or v_august <> 30000 then raise exception 'check: July/August are % / %', v_july, v_august; end if;
  -- The ledger mirrors exactly the historical money, and nothing else from payments.
  if (select coalesce(sum(net_amount_minor), 0) from public.finance_transactions where workspace_id = v_ws and status = 'ACTIVE' and type = 'INCOME' and payment_id is not null) <> 60000 then
    raise exception 'check: the ledger does not mirror 600 € of client payments';
  end if;
  if exists (select 1 from public.finance_transactions t where t.workspace_id = v_ws and t.payment_id is not null and not exists (select 1 from public.payments p where p.id = t.payment_id)) then
    raise exception 'check: a ledger row points at a deleted payment';
  end if;
  if exists (select 1 from public.funding_lots l where l.workspace_id = v_ws and app.lot_consumed(l.id) > l.amount_minor) then raise exception 'check: a lot is over-consumed'; end if;

  -- A second run finds nothing to remove and writes nothing.
  if (v_summary->>'payments')::int + (v_summary->>'requests')::int + (v_summary->>'periods')::int + (v_summary->>'reports')::int > 0 then
  perform app.log_audit(
    v_ws, 'data.reset', 'workspace', v_ws,
    'Datos de prueba eliminados; periodos anclados el 01/09/2026; histórico julio/agosto conservado (300 € + 300 €)',
    v_summary || jsonb_build_object('anchor', c_anchor, 'rate_minor', c_rate, 'periods_after', (select count(*) from public.billing_periods where workspace_id = v_ws)),
    'SYSTEM'
  );
  end if;
  alter table public.audit_events enable trigger audit_events_append_only;

  raise notice 'reset done: %', v_summary;
end $$;
