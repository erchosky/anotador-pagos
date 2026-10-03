import 'server-only';

import { query, type Session } from '@/shared/auth';
import type { CancelledDays, CoveragePeriod, CoverageSummary } from './coverage';

export interface CoveragePaymentLine {
  payment_id: string;
  amount_minor: number;
  paid_at: string;
  method: string | null;
  kind: 'PAYMENT' | 'REFUND';
}

export interface CoverageData {
  agreementId: string | null;
  clientName: string | null;
  periods: CoveragePeriod[];
  /** Live allocations per period, so a day can list the payments behind it. */
  paymentsByPeriod: Record<string, CoveragePaymentLine[]>;
  summary: CoverageSummary | null;
  /**
   * Days not charged (0059), one entry per installment a ticket touches.
   * Signed ones paint their days; pending ones are only mentioned.
   */
  cancelled: Array<CancelledDays & { id: string; billing_period_id: string; reason: string; amount_minor: number; signed: boolean }>;
}

/**
 * Everything the calendar draws, for either role, in one transaction.
 *
 * The OWNER reads billing periods directly; the CLIENT reads its projection,
 * which only contains weeks that are published or carry money (0036). Both
 * get the same `coverage_summary`, computed in SQL over the same rule, so the
 * dashboard widget and the calendar can never disagree.
 */
export async function getCoverageData(session: Session): Promise<CoverageData> {
  const isOwner = session.role === 'OWNER';

  return query(session, async (db) => {
    const agreement = await db.one<{ id: string; client_name: string | null }>(
      isOwner
        ? `select a.id, p.display_name as client_name
           from public.agreements a
           left join public.profiles p on p.id = a.client_user_id
           where a.workspace_id = $1 and a.status in ('ACTIVE', 'PAUSED')
           order by a.starts_on desc limit 1`
        : `select a.id, null::text as client_name
           from public.client_agreements a
           where a.workspace_id = $1
           order by a.starts_on desc limit 1`,
      [session.workspaceId],
    );

    if (!agreement) {
      return { agreementId: null, clientName: null, periods: [], paymentsByPeriod: {}, summary: null, cancelled: [] };
    }

    const periods = await db.query<CoveragePeriod>(
      isOwner
        ? `select bp.id, bp.starts_on::text as starts_on, bp.ends_on::text as ends_on, bp.month_key::text as month_key,
                  bp.amount_due_minor::int as amount_due_minor, al.net::int as allocated_minor,
                  app.billing_status(bp.amount_due_minor, al.net, bp.voided_at) as status,
                  (wr.published_version_id is not null) as is_published
           from public.billing_periods bp
           left join public.weekly_reports wr on wr.billing_period_id = bp.id
           left join lateral (
             select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
             from public.payment_allocations pa join public.payments p on p.id = pa.payment_id
             where pa.billing_period_id = bp.id and p.status = 'RECORDED') al on true
           where bp.agreement_id = $1 and bp.voided_at is null
           order by bp.starts_on`
        : `select p.id, p.starts_on::text as starts_on, p.ends_on::text as ends_on, p.month_key::text as month_key,
                  p.amount_due_minor::int as amount_due_minor, p.paid_minor::int as allocated_minor,
                  p.status, p.is_published
           from public.client_billing_periods p
           where p.agreement_id = $1
           order by p.starts_on`,
      [agreement.id],
    );

    const lines = await db.query<CoveragePaymentLine & { billing_period_id: string }>(
      isOwner
        ? `select x.billing_period_id, x.payment_id, x.net::int as amount_minor, p.paid_at::text as paid_at,
                  pm.name as method, p.kind::text as kind
           from (
             select pa.billing_period_id, pa.payment_id,
                    sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) as net
             from public.payment_allocations pa
             join public.payments px on px.id = pa.payment_id
             join public.billing_periods bp on bp.id = pa.billing_period_id
             where bp.agreement_id = $1 and px.status = 'RECORDED'
             group by pa.billing_period_id, pa.payment_id
             having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) <> 0
           ) x
           join public.payments p on p.id = x.payment_id
           left join public.payment_methods pm on pm.id = p.payment_method_id
           order by p.paid_at`
        : `select w.billing_period_id, w.payment_id, w.allocated_minor::int as amount_minor,
                  h.paid_at::text as paid_at, h.method_name as method, 'PAYMENT'::text as kind
           from public.client_payment_weeks w
           join public.client_payment_history h on h.id = w.payment_id
           where h.agreement_id = $1 and h.status = 'RECORDED'
           order by h.paid_at`,
      [agreement.id],
    );

    const summary = await db.rpc<CoverageData['summary']>('public.coverage_summary', [agreement.id]);

    // RLS gives each side its own: the workspace's for the OWNER, the ones
    // addressed to them for the CLIENT.
    const cancelled = await db.query<CoverageData['cancelled'][number]>(
      `select c.id, l.billing_period_id, l.days_from::text as "from", l.days_to::text as "to",
              c.reason, l.amount_minor::int as amount_minor, (c.confirmed_at is not null) as signed
       from public.day_cancellations c
       join public.day_cancellation_lines l on l.cancellation_id = c.id
       where c.agreement_id = $1
         and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) in ('PENDING', 'CONFIRMED')
       order by l.days_from`,
      [agreement.id],
    );

    const paymentsByPeriod: Record<string, CoveragePaymentLine[]> = {};
    for (const { billing_period_id, ...line } of lines) {
      (paymentsByPeriod[billing_period_id] ??= []).push(line);
    }

    return { agreementId: agreement.id, clientName: agreement.client_name, periods, paymentsByPeriod, summary, cancelled };
  });
}
