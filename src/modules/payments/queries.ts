import 'server-only';

import { query, type Session } from '@/shared/auth';
import { notFound } from '@/shared/errors';
import type { DateOnly, DatePrecision } from '@/shared/dates';

export interface PaymentListItem {
  id: string;
  kind: 'PAYMENT' | 'REFUND';
  /** The base: what the OWNER recorded (a PAYMENT) or returned of it (a REFUND). */
  amount_minor: number;
  /** The voluntary extra signed by the CLIENT (0054), or the part of it a refund returned. Never part of the debt. */
  extra_minor: number;
  allocated_minor: number;
  refunded_minor: number;
  extra_refunded_minor: number;
  /** Money still applicable to an installment: amount − allocated − refunded. Zero for refunds and historical payments. */
  unallocated_minor: number;
  paid_at: string;
  method: string | null;
  account: string | null;
  reference: string | null;
  status: 'RECORDED' | 'VOIDED';
  historical: boolean;
  /** MONTH: only the month is known; `paid_at` is an anchor, never a fact (0041). */
  date_precision: DatePrecision;
  /** The month's total by that method; how many payments made it up is unknown. */
  month_total: boolean;
  week_count: number;
  parent_payment_id: string | null;
  confirmation_status: 'PENDING' | 'CONFIRMED' | 'EXPIRED' | 'REVOKED' | null;
}

export interface PaymentDetail extends PaymentListItem {
  notes: string | null;
  void_reason: string | null;
  agreement_id: string;
  allocations: Array<{
    billing_period_id: string;
    starts_on: DateOnly;
    ends_on: DateOnly;
    amount_minor: number;
    amount_due_minor: number;
    period_allocated_minor: number;
  }>;
  refunds: Array<{ id: string; amount_minor: number; extra_minor: number; paid_at: string; notes: string | null; status: 'RECORDED' | 'VOIDED' }>;
  timeline: Array<{ at: string; event: string; summary: string | null }>;
}

/**
 * The allocation and refund totals are joined once per payment. They are the
 * same expressions as `app.payment_allocated`, `app.payment_refunded`,
 * `app.payment_extra_refunded` and `app.payment_available`, which are
 * SECURITY DEFINER and therefore never inlined: four calls per row ran the
 * same aggregates four times for every payment on the page.
 */
const TOTALS_JOIN = `
  cross join lateral (
    select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net,
           count(distinct pa.billing_period_id) filter (where pa.kind = 'ALLOCATION') as weeks
    from public.payment_allocations pa
    where pa.payment_id = p.id
  ) al
  cross join lateral (
    select coalesce(sum(r.amount_minor), 0)::bigint as refunded,
           coalesce(sum(r.extra_minor), 0)::bigint as extra_refunded
    from public.payments r
    where r.parent_payment_id = p.id and r.kind = 'REFUND' and r.status = 'RECORDED'
  ) rf
`;

/** `app.payment_available`, inline: zero unless a live, non-historical payment. */
const UNALLOCATED = `
  (case when p.status <> 'RECORDED' or p.kind <> 'PAYMENT' or p.historical then 0
        else p.amount_minor - al.net - rf.refunded end)`;

const COLUMNS = `
  p.id,
  p.kind::text as kind,
  p.amount_minor::int as amount_minor,
  p.extra_minor::int as extra_minor,
  al.net::int as allocated_minor,
  rf.refunded::int as refunded_minor,
  rf.extra_refunded::int as extra_refunded_minor,
  ${UNALLOCATED}::int as unallocated_minor,
  p.paid_at::text as paid_at,
  pm.name as method,
  a.name as account,
  p.reference,
  p.status::text as status,
  p.historical,
  p.date_precision,
  p.month_total,
  p.parent_payment_id,
  al.weeks::int as week_count,
  (select app.confirmation_status(r.revoked_at, c.confirmed_at, r.expires_at)::text
     from public.payment_confirmation_requests r
     left join public.payment_confirmations c on c.request_id = r.id
     where r.payment_id = p.id
     order by r.created_at desc limit 1) as confirmation_status
`;

export type PaymentFilter = 'todos' | 'pagos' | 'reembolsos' | 'sin-asignar' | 'anulados';

export interface PaymentsPage {
  payments: PaymentListItem[];
  /** Cursor for the next page: the `paid_at|id` of the last row, or null at the end. */
  nextCursor: string | null;
  total: number;
}

export const PAYMENTS_PER_PAGE = 25;

function decodeCursor(cursor: string | undefined): { paidAt: string; id: string } | null {
  if (!cursor) return null;
  const [paidAt, id] = cursor.split('|');
  if (!paidAt || !id || !/^[0-9a-f-]{36}$/i.test(id) || Number.isNaN(Date.parse(paidAt))) return null;
  return { paidAt, id };
}

/**
 * Payment history, a page at a time.
 *
 * Keyset pagination on `(paid_at, id)`: a `limit 100` hid history silently
 * once the list grew past it, and offsets shift when a payment is backdated.
 */
export async function listPayments(
  session: Session,
  options: { filter?: PaymentFilter; cursor?: string; month?: string } = {},
): Promise<PaymentsPage> {
  const filter = options.filter ?? 'todos';
  const cursor = decodeCursor(options.cursor);

  return query(session, async (db) => {
    // The month filter compares `paid_at` with the month's bounds as instants
    // in the workspace timezone — the index on (paid_at) applies — instead of
    // formatting every row's date. Same rows as `to_char(paid_at at time zone
    // tz, 'YYYY-MM') = month`, proven by payments.test.ts.
    const predicate = `
      p.workspace_id = $1
      and ($2::text is null
           or (p.paid_at >= (($2 || '-01')::date::timestamp at time zone $3)
               and p.paid_at < ((($2 || '-01')::date + interval '1 month')::timestamp at time zone $3)))
      and case $4
            when 'pagos' then p.kind = 'PAYMENT' and p.status = 'RECORDED'
            when 'reembolsos' then p.kind = 'REFUND'
            when 'sin-asignar' then p.status = 'RECORDED' and p.kind = 'PAYMENT' and not p.historical
              and p.amount_minor
                  - coalesce((select sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end)
                                from public.payment_allocations pa where pa.payment_id = p.id), 0)
                  - coalesce((select sum(r.amount_minor) from public.payments r
                               where r.parent_payment_id = p.id and r.kind = 'REFUND' and r.status = 'RECORDED'), 0) > 0
            when 'anulados' then p.status = 'VOIDED'
            else true
          end`;

    const rows = await db.query<PaymentListItem>(
      `select ${COLUMNS}
       from public.payments p
       left join public.payment_methods pm on pm.id = p.payment_method_id
       left join public.accounts a on a.id = p.destination_account_id
       ${TOTALS_JOIN}
       where ${predicate}
         and ($5::timestamptz is null or (p.paid_at, p.id) < ($5::timestamptz, $6::uuid))
       order by p.paid_at desc, p.id desc
       limit ${PAYMENTS_PER_PAGE + 1}`,
      [session.workspaceId, options.month ?? null, session.timezone, filter, cursor?.paidAt ?? null, cursor?.id ?? null],
    );

    const total = await db.one<{ count: number }>(
      `select count(*)::int as count from public.payments p where ${predicate}`,
      [session.workspaceId, options.month ?? null, session.timezone, filter],
    );

    const hasMore = rows.length > PAYMENTS_PER_PAGE;
    const payments = hasMore ? rows.slice(0, PAYMENTS_PER_PAGE) : rows;
    const last = payments[payments.length - 1];

    return {
      payments,
      nextCursor: hasMore && last ? `${last.paid_at}|${last.id}` : null,
      total: total?.count ?? 0,
    };
  });
}

export async function getPayment(session: Session, paymentId: string): Promise<PaymentDetail> {
  return query(session, async (db) => {
    const payment = await db.one<
      PaymentDetail & {
        allocation_rows: PaymentDetail['allocations'] | null;
        refund_rows: PaymentDetail['refunds'] | null;
        timeline_rows: PaymentDetail['timeline'] | null;
      }
    >(
      `select ${COLUMNS}, p.notes, p.void_reason, p.agreement_id,
              (select jsonb_agg(jsonb_build_object(
                 'billing_period_id', x.billing_period_id, 'starts_on', bp.starts_on::text, 'ends_on', bp.ends_on::text,
                 'amount_minor', x.net::int, 'amount_due_minor', bp.amount_due_minor::int,
                 'period_allocated_minor', app.period_allocated(bp.id)::int) order by bp.starts_on)
                 from (
                   select pa.billing_period_id,
                          sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) as net
                   from public.payment_allocations pa
                   where pa.payment_id = p.id
                   group by pa.billing_period_id
                   having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) <> 0
                 ) x
                 join public.billing_periods bp on bp.id = x.billing_period_id) as allocation_rows,
              (select jsonb_agg(jsonb_build_object(
                 'id', r.id, 'amount_minor', r.amount_minor::int, 'extra_minor', r.extra_minor::int, 'paid_at', r.paid_at::text, 'notes', r.notes,
                 'status', r.status::text) order by r.paid_at desc)
                 from public.payments r
                 where r.parent_payment_id = p.id and r.kind = 'REFUND') as refund_rows,
              (select jsonb_agg(jsonb_build_object('at', e.created_at::text, 'event', e.event_type, 'summary', e.summary) order by e.created_at)
                 from public.audit_events e
                 where e.workspace_id = p.workspace_id
                   and ((e.entity_type = 'payment' and (e.entity_id = p.id or e.entity_id in (
                          select r.id from public.payments r where r.parent_payment_id = p.id)))
                     or (e.entity_type in ('payment_confirmation_request', 'payment_confirmation')
                         and e.entity_id in (
                           select r.id from public.payment_confirmation_requests r where r.payment_id = p.id
                           union select c.id from public.payment_confirmations c where c.payment_id = p.id)))) as timeline_rows
       from public.payments p
       left join public.payment_methods pm on pm.id = p.payment_method_id
       left join public.accounts a on a.id = p.destination_account_id
       ${TOTALS_JOIN}
       where p.workspace_id = $1 and p.id = $2`,
      [session.workspaceId, paymentId],
    );

    if (!payment) throw notFound({ message: 'No hemos encontrado ese pago.' });

    const { allocation_rows, refund_rows, timeline_rows, ...rest } = payment;
    return {
      ...rest,
      allocations: allocation_rows ?? [],
      refunds: refund_rows ?? [],
      timeline: timeline_rows ?? [],
    };
  });
}

export interface PaymentFormOptions {
  agreementId: string;
  clientName: string | null;
  /** `account_type` is the kind of account this method belongs in, or null
   *  when it fits anywhere (0030). */
  methods: Array<{ id: string; name: string; code: string; account_type: string | null }>;
  accounts: Array<{ id: string; name: string; type: string }>;
  /** What the last payment used, so the common case needs no choosing. */
  defaultMethodId: string | null;
  defaultAccountId: string | null;
  outstandingWeeks: Array<{
    id: string;
    starts_on: DateOnly;
    ends_on: DateOnly;
    outstanding_minor: number;
    amount_due_minor: number;
  }>;
  /** Recent payments, so the form can warn about a likely duplicate (§15.6). */
  recentPayments: Array<{ id: string; amount_minor: number; paid_on: DateOnly; payment_method_id: string | null }>;
}

export async function getPaymentFormOptions(session: Session): Promise<PaymentFormOptions> {
  return query(session, async (db) => {
    const row = await db.one<{
      agreement_id: string | null;
      client_name: string | null;
      methods: PaymentFormOptions['methods'] | null;
      accounts: PaymentFormOptions['accounts'] | null;
      outstanding: PaymentFormOptions['outstandingWeeks'] | null;
      last_method: string | null;
      last_account: string | null;
      recent: PaymentFormOptions['recentPayments'] | null;
    }>(
      `with agreement as (
         select a.id, a.client_user_id from public.agreements a
         where a.workspace_id = $1 and a.status in ('ACTIVE', 'PAUSED')
         order by a.starts_on desc limit 1
       )
       select
         (select id from agreement) as agreement_id,
         (select pr.display_name from agreement ag join public.profiles pr on pr.id = ag.client_user_id) as client_name,
         (select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'code', code, 'account_type', account_type::text) order by sort_order)
            from public.payment_methods where workspace_id = $1 and active) as methods,
         (select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'type', type::text) order by sort_order, name)
            from public.accounts where workspace_id = $1 and archived_at is null) as accounts,
         (select jsonb_agg(jsonb_build_object(
            'id', bp.id, 'starts_on', bp.starts_on::text, 'ends_on', bp.ends_on::text,
            'outstanding_minor', (bp.amount_due_minor - al.net)::int, 'amount_due_minor', bp.amount_due_minor::int) order by bp.starts_on)
            from public.billing_periods bp
            left join lateral (
              select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
              from public.payment_allocations pa join public.payments p on p.id = pa.payment_id
              where pa.billing_period_id = bp.id and p.status = 'RECORDED') al on true
            where bp.workspace_id = $1 and bp.voided_at is null and bp.amount_due_minor > al.net) as outstanding,
         (select payment_method_id from public.payments
            where workspace_id = $1 and kind = 'PAYMENT' and status = 'RECORDED' and not historical
            order by paid_at desc limit 1) as last_method,
         (select destination_account_id from public.payments
            where workspace_id = $1 and kind = 'PAYMENT' and status = 'RECORDED' and not historical
            order by paid_at desc limit 1) as last_account,
         (select jsonb_agg(jsonb_build_object(
            'id', p.id, 'amount_minor', p.amount_minor::int,
            'paid_on', (p.paid_at at time zone $2)::date::text, 'payment_method_id', p.payment_method_id))
            from public.payments p
            where p.workspace_id = $1 and p.kind = 'PAYMENT' and p.status = 'RECORDED'
              -- A historical row is not something recorded a moment ago, and a
              -- month total is not a payment at all: neither is a duplicate candidate.
              and not p.historical
              and p.paid_at >= now() - interval '45 days') as recent`,
      [session.workspaceId, session.timezone],
    );

    const methods = row?.methods ?? [];
    const accounts = row?.accounts ?? [];

    return {
      agreementId: row?.agreement_id ?? '',
      clientName: row?.client_name ?? null,
      methods,
      accounts,
      defaultMethodId: row?.last_method ?? methods[0]?.id ?? null,
      defaultAccountId: row?.last_account ?? accounts[0]?.id ?? null,
      outstandingWeeks: row?.outstanding ?? [],
      recentPayments: row?.recent ?? [],
    };
  });
}

export interface ReallocatableWeek {
  id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  amount_due_minor: number;
  others_allocated_minor: number;
}

/**
 * Every live week of the payment's agreement, with what *other* payments put on
 * it, so the reallocation screen can show what each week still owes without
 * counting this payment against itself. Recent first; the current allocations
 * of this payment are always included whatever their date.
 */
export async function listReallocatableWeeks(session: Session, paymentId: string): Promise<ReallocatableWeek[]> {
  return query(session, (db) =>
    db.query<ReallocatableWeek>(
      `select bp.id, bp.starts_on::text as starts_on, bp.ends_on::text as ends_on,
              bp.amount_due_minor::int as amount_due_minor,
              coalesce((
                select sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end)
                from public.payment_allocations pa
                join public.payments px on px.id = pa.payment_id
                where pa.billing_period_id = bp.id and px.status = 'RECORDED' and pa.payment_id <> $2
              ), 0)::int as others_allocated_minor
       from public.billing_periods bp
       join public.payments p on p.agreement_id = bp.agreement_id and p.id = $2
       where bp.workspace_id = $1 and bp.voided_at is null
       order by bp.starts_on`,
      [session.workspaceId, paymentId],
    ),
  );
}
