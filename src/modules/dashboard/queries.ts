import 'server-only';

import { query, type Session } from '@/shared/auth';
import { todayInWorkspace, monthKeyOf, type DateOnly, type DatePrecision } from '@/shared/dates';
import type { PeriodStatus } from '@/shared/ui';
import type { CoverageSummary } from '@/modules/coverage/coverage';

export interface PeriodSummary {
  id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  month_key: DateOnly;
  amount_due_minor: number;
  allocated_minor: number;
  outstanding_minor: number;
  status: PeriodStatus;
  is_published: boolean;
  has_unpublished_changes: boolean;
  report_id: string | null;
}

export interface ExtrasSummary {
  month_minor: number;
  year_minor: number;
  total_minor: number;
  count: number;
}

export interface OwnerDashboard {
  today: DateOnly;
  month: string;
  agreementId: string | null;
  clientName: string | null;
  currentPeriod: PeriodSummary | null;
  /**
   * Weeks of the month, week by week (BR-32, 0040): covered never exceeds what
   * a week owed, pending is what each week still owes, overpaid is the excess.
   * due = covered + pending. Straight from `month_summary`; never recomputed here.
   */
  monthGeneratedMinor: number;
  monthCollectedMinor: number;
  monthOutstandingMinor: number;
  monthOverpaidMinor: number;
  /** The monthly rate in force this month (the obligation), or null before the agreement. */
  monthRateMinor: number | null;
  /** Voluntary extras received this month, net of extras refunded. Never part of the debt. */
  monthExtrasMinor: number;
  extras: ExtrasSummary;
  /** Money that actually arrived during the month, refunds netted off, and by method. */
  monthCashReceivedMinor: number;
  monthGrossReceivedMinor: number;
  monthRefundsMinor: number;
  monthReceivedByMethod: Array<{ method: string; amount_minor: number }>;
  coverage: CoverageSummary | null;
  /** The current month's installments, oldest first: the timeline. */
  monthPeriods: PeriodSummary[];
  /** Ended, unpaid installments: what is owed today (0044). The current one is not among them. */
  pendingPeriods: PeriodSummary[];
  pendingPeriodCount: number;
  recentPayments: RecentPayment[];
  unallocatedPayments: number;
  pendingConfirmations: number;
}

export interface RecentPayment {
  id: string;
  kind: 'PAYMENT' | 'REFUND';
  amount_minor: number;
  extra_minor: number;
  paid_at: string;
  date_precision: DatePrecision;
  month_total: boolean;
  method: string | null;
  status: 'RECORDED' | 'VOIDED';
  week_count: number;
  unallocated_minor: number;
  confirmation_status: 'PENDING' | 'CONFIRMED' | 'EXPIRED' | 'REVOKED' | null;
}

/**
 * Everything the home screen shows, in one transaction and two statements.
 *
 * It used to be eight statements in a row, each waiting for the previous one;
 * from a serverless function to a managed database every one of them is a
 * network round trip, and the home page is the one everybody opens first. The
 * allocation totals are joined in once per query instead of being computed by
 * a function call per row (`app.period_allocated`), which the planner cannot
 * inline because it is SECURITY DEFINER.
 */
export async function getOwnerDashboard(session: Session): Promise<OwnerDashboard> {
  const today = todayInWorkspace(new Date(), session.timezone);
  const month = monthKeyOf(today);

  return query(session, async (db) => {
    // Self-healing: the scheduler may have missed a tick (ADR-012). Only when
    // the current installment is actually missing, so the common case costs
    // nothing. A voided one is not missing: it is never generated again (0059).
    await db.one(
      `select case
         when exists (select 1 from public.billing_periods bp
                       where bp.workspace_id = $1
                         and $2::date between bp.starts_on and bp.ends_on)
         then 0
         else public.ensure_billing_periods($1, $2::date)
       end as created`,
      [session.workspaceId, today],
    );

    const row = await db.one<{
      agreement_id: string | null;
      client_name: string | null;
      current_period: PeriodSummary | null;
      month_totals: { generated_minor: number; collected_minor: number; outstanding_minor: number; overpaid_minor: number; rate_minor: number | null; extras_minor: number };
      extras: ExtrasSummary;
      received: {
        gross: number;
        refunds: number;
        by_method: Array<{ method: string; amount_minor: number }> | null;
      };
      coverage: CoverageSummary | null;
      month_periods: PeriodSummary[] | null;
      pending_periods: PeriodSummary[] | null;
      pending_count: number;
      recent_payments: RecentPayment[] | null;
      unallocated_payments: number;
      pending_confirmations: number;
    }>(
      `with agreement as (
         select a.id, a.client_user_id
         from public.agreements a
         where a.workspace_id = $1 and a.status in ('ACTIVE', 'PAUSED')
         order by a.starts_on desc
         limit 1
       ),
       periods as (
         select bp.id, bp.starts_on, bp.ends_on, bp.month_key, bp.amount_due_minor, bp.voided_at,
                coalesce(al.net, 0)::bigint as allocated,
                wr.id as report_id, wr.published_version_id,
                (wr.id is not null and wr.draft_content_hash is distinct from wr.last_published_hash) as dirty
         from public.billing_periods bp
         left join public.weekly_reports wr on wr.billing_period_id = bp.id
         left join lateral (
           select sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) as net
           from public.payment_allocations pa
           join public.payments p on p.id = pa.payment_id
           where pa.billing_period_id = bp.id and p.status = 'RECORDED'
         ) al on true
         where bp.workspace_id = $1 and bp.voided_at is null
       ),
       shaped as (
         select id, starts_on::text as starts_on, ends_on::text as ends_on, month_key::text as month_key,
                amount_due_minor::int as amount_due_minor, allocated::int as allocated_minor,
                greatest(amount_due_minor - allocated, 0)::int as outstanding_minor,
                app.billing_status(amount_due_minor, allocated, voided_at) as status,
                (published_version_id is not null) as is_published,
                dirty as has_unpublished_changes, report_id,
                starts_on as sort_key, ends_on as end_key, month_key as month_sort,
                amount_due_minor as due_raw, allocated as allocated_raw
         from periods
       ),
       month_payments as (
         select p.kind, p.amount_minor, pm.name as method
         from public.payments p
         left join public.payment_methods pm on pm.id = p.payment_method_id
         where p.workspace_id = $1 and p.status = 'RECORDED'
           and (p.paid_at at time zone $3) >= date_trunc('month', $2::date::timestamp)
           and (p.paid_at at time zone $3) < date_trunc('month', $2::date::timestamp) + interval '1 month'
       )
       select
         (select id from agreement) as agreement_id,
         (select pr.display_name from agreement ag join public.profiles pr on pr.id = ag.client_user_id) as client_name,
         (select to_jsonb(s) - 'sort_key' - 'end_key' - 'month_sort' - 'due_raw' - 'allocated_raw'
            from shaped s where $2::date between s.sort_key and s.end_key limit 1) as current_period,
         (select jsonb_build_object(
            'generated_minor', (s ->> 'generated_minor')::int,
            'collected_minor', (s ->> 'collected_minor')::int,
            'outstanding_minor', (s ->> 'outstanding_minor')::int,
            'overpaid_minor', (s ->> 'overpaid_minor')::int,
            'rate_minor', (s ->> 'rate_minor')::int,
            'extras_minor', (s ->> 'extras_minor')::int)
            from public.month_summary($1, date_trunc('month', $2::date::timestamp)::date) s) as month_totals,
         (select public.extras_summary($1, $2::date)) as extras,
         (select jsonb_build_object(
            'gross', coalesce(sum(amount_minor) filter (where kind = 'PAYMENT'), 0)::int,
            'refunds', coalesce(sum(amount_minor) filter (where kind = 'REFUND'), 0)::int,
            'by_method', (select jsonb_agg(jsonb_build_object('method', coalesce(method, 'Sin método'), 'amount_minor', total::int) order by total desc)
                           from (select method, sum(case when kind = 'PAYMENT' then amount_minor else -amount_minor end) as total
                                 from month_payments group by method) x))
            from month_payments) as received,
         (select public.coverage_summary(id) from agreement) as coverage,
         (select jsonb_agg(to_jsonb(s) - 'sort_key' - 'end_key' - 'month_sort' - 'due_raw' - 'allocated_raw' order by s.sort_key)
            from shaped s where s.month_sort = date_trunc('month', $2::date::timestamp)::date) as month_periods,
         (select jsonb_agg(to_jsonb(s) - 'sort_key' - 'end_key' - 'month_sort' - 'due_raw' - 'allocated_raw' order by s.sort_key)
            from (select * from shaped where allocated_raw < due_raw and end_key < $2::date order by sort_key limit 3) s) as pending_periods,
         (select count(*)::int from shaped where allocated_raw < due_raw and end_key < $2::date) as pending_count,
         (select jsonb_agg(jsonb_build_object(
            'id', p.id, 'kind', p.kind::text, 'amount_minor', p.amount_minor::int, 'extra_minor', p.extra_minor::int, 'paid_at', p.paid_at::text,
            'date_precision', p.date_precision, 'month_total', p.month_total,
            'method', pm.name, 'status', p.status::text,
            'week_count', (select count(distinct pa.billing_period_id) from public.payment_allocations pa where pa.payment_id = p.id),
            'unallocated_minor', app.payment_available(p.id)::int,
            'confirmation_status', (select app.confirmation_status(r.revoked_at, c.confirmed_at, r.expires_at)::text
                                      from public.payment_confirmation_requests r
                                      left join public.payment_confirmations c on c.request_id = r.id
                                      where r.payment_id = p.id
                                      order by r.created_at desc limit 1)) order by p.paid_at desc)
            from (select * from public.payments p where p.workspace_id = $1 order by p.paid_at desc limit 5) p
            left join public.payment_methods pm on pm.id = p.payment_method_id) as recent_payments,
         (select count(*)::int from public.payments p
            where p.workspace_id = $1 and p.status = 'RECORDED' and p.kind = 'PAYMENT' and not p.historical
              and p.amount_minor
                  - coalesce((select sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end)
                                from public.payment_allocations pa where pa.payment_id = p.id), 0)
                  - coalesce((select sum(r.amount_minor) from public.payments r
                               where r.parent_payment_id = p.id and r.kind = 'REFUND' and r.status = 'RECORDED'), 0) > 0) as unallocated_payments,
         (select count(*)::int from public.payment_confirmation_requests r
            where r.workspace_id = $1 and r.revoked_at is null and r.expires_at >= now()
              and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id)) as pending_confirmations`,
      [session.workspaceId, today, session.timezone],
    );

    return {
      today,
      month,
      agreementId: row?.agreement_id ?? null,
      clientName: row?.client_name ?? null,
      currentPeriod: row?.current_period ?? null,
      monthGeneratedMinor: row?.month_totals.generated_minor ?? 0,
      monthCollectedMinor: row?.month_totals.collected_minor ?? 0,
      monthOutstandingMinor: row?.month_totals.outstanding_minor ?? 0,
      monthOverpaidMinor: row?.month_totals.overpaid_minor ?? 0,
      monthRateMinor: row?.month_totals.rate_minor ?? null,
      monthExtrasMinor: row?.month_totals.extras_minor ?? 0,
      extras: row?.extras ?? { month_minor: 0, year_minor: 0, total_minor: 0, count: 0 },
      monthGrossReceivedMinor: row?.received.gross ?? 0,
      monthRefundsMinor: row?.received.refunds ?? 0,
      monthCashReceivedMinor: (row?.received.gross ?? 0) - (row?.received.refunds ?? 0),
      monthReceivedByMethod: row?.received.by_method ?? [],
      coverage: row?.coverage ?? null,
      monthPeriods: row?.month_periods ?? [],
      pendingPeriods: row?.pending_periods ?? [],
      pendingPeriodCount: row?.pending_count ?? 0,
      recentPayments: row?.recent_payments ?? [],
      unallocatedPayments: row?.unallocated_payments ?? 0,
      pendingConfirmations: row?.pending_confirmations ?? 0,
    };
  });
}
