import 'server-only';

import { query, type Session } from '@/shared/auth';
import { notFound } from '@/shared/errors';
import { monthKeyOf, todayInWorkspace, type DateOnly, type DatePrecision } from '@/shared/dates';
import type { PeriodStatus } from '@/shared/ui';
import type { ReportBlock } from '@/modules/weeks/types';
import type { CoverageSummary } from '@/modules/coverage/coverage';

/**
 * Everything here reads the `client_*` projection views, which are defined once
 * in SQL and filter by membership rather than by role (PERMISSIONS §4). That is
 * what makes the OWNER's "Ver como CLIENT" preview provably identical.
 */

export interface ClientWeek {
  id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  month_key: DateOnly;
  amount_due_minor: number;
  paid_minor: number;
  outstanding_minor: number;
  status: PeriodStatus;
  is_published: boolean;
  version_id: string | null;
  title: string | null;
  published_at: string | null;
  comment_count: number;
}

export interface ClientMonth {
  month_key: DateOnly;
  generated_minor: number;
  paid_minor: number;
  outstanding_minor: number;
  week_count: number;
}

export interface ClientPayment {
  id: string;
  kind: 'PAYMENT' | 'REFUND';
  amount_minor: number;
  paid_at: string;
  date_precision: DatePrecision;
  month_total: boolean;
  payment_method: string | null;
}

const WEEK_COLUMNS = `
  p.id,
  p.starts_on::text as starts_on,
  p.ends_on::text as ends_on,
  p.month_key::text as month_key,
  p.amount_due_minor::int as amount_due_minor,
  p.paid_minor::int as paid_minor,
  p.outstanding_minor::int as outstanding_minor,
  p.status,
  p.is_published,
  v.version_id,
  v.title,
  v.published_at::text as published_at,
  coalesce((
    select count(*) from public.comments c
    where c.subject_id = v.version_id and c.deleted_at is null
  ), 0)::int as comment_count
`;

/** Only published weeks exist for the CLIENT; a draft is invisible (BR-131). */
export async function listClientWeeks(session: Session, month?: string): Promise<ClientWeek[]> {
  return query(session, (db) =>
    db.query<ClientWeek>(
      `select ${WEEK_COLUMNS}
       from public.client_billing_periods p
       join public.client_weekly_publications v on v.billing_period_id = p.id
       where ($1::text is null or to_char(p.month_key, 'YYYY-MM') = $1)
       order by p.starts_on desc`,
      [month ?? null],
    ),
  );
}

export async function getClientWeek(
  session: Session,
  periodId: string,
): Promise<ClientWeek & { blocks: ReportBlock[] }> {
  return query(session, async (db) => {
    const week = await db.one<ClientWeek>(
      `select ${WEEK_COLUMNS}
       from public.client_billing_periods p
       join public.client_weekly_publications v on v.billing_period_id = p.id
       where p.id = $1`,
      [periodId],
    );

    if (!week || !week.version_id) {
      throw notFound({ message: 'Esta cuota todavía no está publicada.' });
    }

    const blocks = await db.query<ReportBlock>(
      `select id, type::text as type, content, attachment_version_id as attachment_id
       from public.client_publication_blocks
       where version_id = $1
       order by position`,
      [week.version_id],
    );

    return { ...week, blocks };
  });
}

export async function listClientMonths(session: Session): Promise<ClientMonth[]> {
  return query(session, (db) =>
    db.query<ClientMonth>(
      `select month_key::text as month_key,
              generated_minor::int as generated_minor,
              paid_minor::int as paid_minor,
              outstanding_minor::int as outstanding_minor,
              week_count::int as week_count
       from public.client_monthly_summary
       order by month_key desc`,
    ),
  );
}

export interface PendingConfirmationSummary {
  request_id: string;
  amount_minor: number;
  weeks: number;
}

/** A payment the OWNER wrote down that is waiting for the CLIENT's signature. */
export interface PendingSignature {
  payment_id: string;
  amount_minor: number;
  extra_minor: number;
  paid_at: string;
  date_precision: DatePrecision;
  method: string | null;
}

/** One of the month's four installments, as the CLIENT's timeline draws it. */
export interface ClientInstallment {
  id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  amount_due_minor: number;
  allocated_minor: number;
  outstanding_minor: number;
  status: PeriodStatus;
}

export type ClientCoverage = CoverageSummary;

export interface ClientDashboard {
  clientName: string | null;
  agreementId: string | null;
  pendingConfirmations: PendingConfirmationSummary[];
  /** Payments the OWNER wrote down that the CLIENT has not signed yet (0046). */
  today: DateOnly;
  month: string;
  currentMonth: ClientMonth | null;
  totals: { generated_minor: number; paid_minor: number; outstanding_minor: number };
  coverage: ClientCoverage | null;
  /** The current month's installments, oldest first: the timeline on the home screen. */
  installments: ClientInstallment[];
  /** Payments waiting for a signature, newest first. */
  pendingSignatures: PendingSignature[];
  latestWeek: ClientWeek | null;
  recentPayments: ClientPayment[];
  months: ClientMonth[];
}

/**
 * The CLIENT's home, in one transaction and two statements. Every figure reads
 * the `client_*` projection, so it is exactly what the OWNER's preview sees.
 */
export async function getClientDashboard(session: Session): Promise<ClientDashboard> {
  const today = todayInWorkspace(new Date(), session.timezone);
  const month = monthKeyOf(today);

  const { months, weeks, recentPayments, installments, pendingSignatures, meta } = await query(session, async (db) => {
    const meta = await db.one<{
      agreement_id: string | null;
      client_name: string | null;
      coverage: ClientCoverage | null;
      pending: PendingConfirmationSummary[];
    }>(
      `with agreement as (select id from public.client_agreements order by starts_on desc limit 1)
       select
         (select id from agreement) as agreement_id,
         (select p.display_name from public.agreements a
            join public.profiles p on p.id = a.client_user_id
            where a.id = (select id from agreement)) as client_name,
         (select public.coverage_summary(id) from agreement) as coverage,
         public.pending_confirmations_for_client() as pending`,
    );
    return {
      meta,
      months: await db.query<ClientMonth>(
        `select month_key::text as month_key,
                generated_minor::int as generated_minor,
                paid_minor::int as paid_minor,
                outstanding_minor::int as outstanding_minor,
                week_count::int as week_count
         from public.client_monthly_summary
         order by month_key desc`,
      ),
      weeks: await db.query<ClientWeek>(
        `select ${WEEK_COLUMNS}
         from public.client_billing_periods p
         join public.client_weekly_publications v on v.billing_period_id = p.id
         order by p.starts_on desc
         limit 1`,
      ),
      recentPayments: await db.query<ClientPayment>(
        `select id, kind::text as kind, amount_minor::int as amount_minor,
                paid_at::text as paid_at, payment_method, date_precision, month_total
         from public.client_payments
         order by paid_at desc
         limit 5`,
      ),
      // The month's four installments, whatever their state: the timeline shows
      // the whole month, including the ones that have not started (BR-32).
      installments: await db.query<ClientInstallment>(
        `select id,
                starts_on::text as starts_on,
                ends_on::text as ends_on,
                amount_due_minor::int as amount_due_minor,
                paid_minor::int as allocated_minor,
                outstanding_minor::int as outstanding_minor,
                status
         from public.client_billing_periods
         where to_char(month_key, 'YYYY-MM') = $1
         order by starts_on`,
        [month],
      ),
      pendingSignatures: await db.query<PendingSignature>(
        `select id as payment_id, amount_minor::int as amount_minor, extra_minor::int as extra_minor,
                paid_at::text as paid_at, date_precision, method_name as method
         from public.client_payment_history
         where open_request_id is not null and status = 'RECORDED'
         order by paid_at desc`,
      ),
    };
  });

  const currentMonth = months.find((row) => monthKeyOf(row.month_key) === month) ?? null;

  // Lifetime totals, so the CLIENT can see the relationship as a whole (§219).
  const totals = months.reduce(
    (sum, row) => ({
      generated_minor: sum.generated_minor + row.generated_minor,
      paid_minor: sum.paid_minor + row.paid_minor,
      outstanding_minor: sum.outstanding_minor + row.outstanding_minor,
    }),
    { generated_minor: 0, paid_minor: 0, outstanding_minor: 0 },
  );

  return {
    clientName: meta?.client_name ?? null,
    agreementId: meta?.agreement_id ?? null,
    pendingConfirmations: meta?.pending ?? [],
    today,
    month,
    currentMonth,
    totals,
    coverage: meta?.coverage ?? null,
    installments,
    pendingSignatures,
    latestWeek: weeks[0] ?? null,
    recentPayments,
    months,
  };
}

/* ------------------------------------------------------------------ */
/* Payments                                                            */
/* ------------------------------------------------------------------ */

/**
 * What a payment is, as far as the CLIENT is concerned.
 *
 * Derived, never stored: the status below is a function of the amount, what has
 * been refunded, whether it was voided and whether a signature is outstanding.
 * Storing it would be a second copy of the truth, and the two would disagree
 * the first time a refund landed.
 */
export type ClientPaymentStatus =
  | 'PENDING_CONFIRMATION'
  | 'CONFIRMED'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED'
  | 'VOIDED'
  | 'RECORDED';

export interface ClientPaymentWeek {
  billing_period_id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  amount_due_minor: number;
  allocated_minor: number;
}

export interface ClientPaymentRow {
  id: string;
  amount_minor: number;
  /** The voluntary extra signed with the confirmation (0054); apart from the debt. */
  extra_minor: number;
  extra_refunded_minor: number;
  paid_at: string;
  method_code: string | null;
  method_name: string | null;
  refunded_minor: number;
  allocated_minor: number;
  status: ClientPaymentStatus;
  is_voided: boolean;
  /** Money received before the first week recorded here: real, but covering no week (0035). */
  historical: boolean;
  /** MONTH: only the month is known; the date is never shown as a day (0041). */
  date_precision: DatePrecision;
  month_total: boolean;
  open_request_id: string | null;
  confirmed_at: string | null;
  weeks: ClientPaymentWeek[];
}

export const CLIENT_PAYMENT_FILTERS = ['todos', 'por-confirmar', 'confirmados', 'reembolsados'] as const;
export type ClientPaymentFilter = (typeof CLIENT_PAYMENT_FILTERS)[number];

export function isClientPaymentFilter(value: string | undefined): value is ClientPaymentFilter {
  return CLIENT_PAYMENT_FILTERS.includes(value as ClientPaymentFilter);
}

interface PaymentRecord {
  id: string;
  amount_minor: number;
  extra_minor: number;
  extra_refunded_minor: number;
  paid_at: string;
  status: string;
  historical: boolean;
  date_precision: DatePrecision;
  month_total: boolean;
  method_code: string | null;
  method_name: string | null;
  refunded_minor: number;
  allocated_minor: number;
  open_request_id: string | null;
  confirmed_at: string | null;
}

/** The one place the CLIENT's payment status is decided. */
function statusOf(payment: PaymentRecord): ClientPaymentStatus {
  if (payment.status === 'VOIDED') return 'VOIDED';
  if (payment.refunded_minor >= payment.amount_minor) return 'REFUNDED';
  if (payment.refunded_minor > 0) return 'PARTIALLY_REFUNDED';
  if (payment.confirmed_at) return 'CONFIRMED';
  if (payment.open_request_id) return 'PENDING_CONFIRMATION';
  return 'RECORDED';
}

export interface ClientPaymentPage {
  payments: ClientPaymentRow[];
  /** Totals for the whole history, not for the page being shown. */
  counts: Record<ClientPaymentFilter, number>;
  page: number;
  pageCount: number;
}

export const CLIENT_PAYMENTS_PER_PAGE = 20;

/**
 * The CLIENT's own payment history.
 *
 * Reads the `client_payment_*` views from 0030, which expose the payment, its
 * weeks, its refunds and its signature — and nothing about the OWNER's accounts,
 * ledger, funding lots or other income. Counting happens over the whole history
 * so the filter chips can say how many there are before you press one; only the
 * rows of the requested page are hydrated with their weeks.
 */
export async function getClientPayments(
  session: Session,
  options: { filter?: ClientPaymentFilter; page?: number } = {},
): Promise<ClientPaymentPage> {
  const filter = options.filter ?? 'todos';
  const page = Math.max(1, options.page ?? 1);

  return query(session, async (db) => {
    // Counting happens in SQL over the whole history; only one page of rows is
    // hydrated. The filter predicates are the same derivation `statusOf` uses.
    const counts = await db.one<{ todos: number; por_confirmar: number; confirmados: number; reembolsados: number }>(
      `select count(*)::int as todos,
              count(*) filter (where open_request_id is not null and status = 'RECORDED')::int as por_confirmar,
              count(*) filter (where confirmed_at is not null)::int as confirmados,
              count(*) filter (where refunded_minor > 0)::int as reembolsados
       from public.client_payment_history`,
    );

    const predicate =
      filter === 'por-confirmar'
        ? "open_request_id is not null and status = 'RECORDED'"
        : filter === 'confirmados'
          ? 'confirmed_at is not null'
          : filter === 'reembolsados'
            ? 'refunded_minor > 0'
            : 'true';
    const total = filter === 'por-confirmar' ? counts?.por_confirmar : filter === 'confirmados' ? counts?.confirmados : filter === 'reembolsados' ? counts?.reembolsados : counts?.todos;
    const pageCount = Math.max(1, Math.ceil((total ?? 0) / CLIENT_PAYMENTS_PER_PAGE));
    const current = Math.min(page, pageCount);

    const records = await db.query<PaymentRecord>(
      `select id,
              amount_minor::int as amount_minor,
              extra_minor::int as extra_minor,
              extra_refunded_minor::int as extra_refunded_minor,
              paid_at::text as paid_at,
              status::text as status,
              historical,
              date_precision,
              month_total,
              method_code,
              method_name,
              refunded_minor::int as refunded_minor,
              allocated_minor::int as allocated_minor,
              open_request_id,
              confirmed_at::text as confirmed_at
       from public.client_payment_history
       where ${predicate}
       order by paid_at desc, id
       limit $1 offset $2`,
      [CLIENT_PAYMENTS_PER_PAGE, (current - 1) * CLIENT_PAYMENTS_PER_PAGE],
    );

    const payments: ClientPaymentRow[] = records.map((record) => ({
      id: record.id,
      amount_minor: record.amount_minor,
      extra_minor: record.extra_minor,
      extra_refunded_minor: record.extra_refunded_minor,
      paid_at: record.paid_at,
      method_code: record.method_code,
      method_name: record.method_name,
      refunded_minor: record.refunded_minor,
      allocated_minor: record.allocated_minor,
      status: statusOf(record),
      is_voided: record.status === 'VOIDED',
      historical: record.historical,
      date_precision: record.date_precision,
      month_total: record.month_total,
      open_request_id: record.open_request_id,
      confirmed_at: record.confirmed_at,
      weeks: [],
    }));

    if (payments.length) {
      const weeks = await db.query<ClientPaymentWeek & { payment_id: string }>(
        `select payment_id, billing_period_id,
                starts_on::text as starts_on, ends_on::text as ends_on,
                amount_due_minor::int as amount_due_minor,
                allocated_minor::int as allocated_minor
         from public.client_payment_weeks
         where payment_id = any($1::uuid[])
         order by starts_on`,
        [payments.map((row) => row.id)],
      );

      for (const row of payments) {
        row.weeks = weeks.filter((week) => week.payment_id === row.id);
      }
    }

    return {
      payments,
      counts: {
        todos: counts?.todos ?? 0,
        'por-confirmar': counts?.por_confirmar ?? 0,
        confirmados: counts?.confirmados ?? 0,
        reembolsados: counts?.reembolsados ?? 0,
      },
      page: current,
      pageCount,
    };
  });
}

export interface ClientPaymentRefund {
  id: string;
  /** Base returned. */
  amount_minor: number;
  /** Extra returned (0054). */
  extra_minor: number;
  refunded_at: string;
}

export interface ClientPaymentSignature {
  id: string;
  confirmed_at: string;
  statement_version: string;
  statement_text: string;
  request_revoked_at: string | null;
  payment_amount_minor: number;
  /** What was signed (0054): base, extra and their sum. */
  base_amount_minor: number;
  extra_minor: number;
  total_minor: number;
  payment_method_display: string | null;
  payment_paid_at: string;
  /** False when the weeks the payment covers changed after this was signed (0038). */
  matches_allocations: boolean;
}

export interface ClientPaymentDetail extends ClientPaymentRow {
  refunds: ClientPaymentRefund[];
  signatures: ClientPaymentSignature[];
}

/** One payment, with everything that ever happened to it. */
export async function getClientPayment(session: Session, paymentId: string): Promise<ClientPaymentDetail> {
  return query(session, async (db) => {
    const record = await db.one<PaymentRecord>(
      `select id,
              amount_minor::int as amount_minor,
              extra_minor::int as extra_minor,
              extra_refunded_minor::int as extra_refunded_minor,
              paid_at::text as paid_at,
              status::text as status,
              historical,
              date_precision,
              month_total,
              method_code,
              method_name,
              refunded_minor::int as refunded_minor,
              allocated_minor::int as allocated_minor,
              open_request_id,
              confirmed_at::text as confirmed_at
       from public.client_payment_history
       where id = $1`,
      [paymentId],
    );

    if (!record) throw notFound({ message: 'No hemos encontrado ese pago.' });

    const weeks = await db.query<ClientPaymentWeek>(
      `select billing_period_id, starts_on::text as starts_on, ends_on::text as ends_on,
              amount_due_minor::int as amount_due_minor, allocated_minor::int as allocated_minor
       from public.client_payment_weeks
       where payment_id = $1
       order by starts_on`,
      [paymentId],
    );

    const refunds = await db.query<ClientPaymentRefund>(
      `select id, amount_minor::int as amount_minor, extra_minor::int as extra_minor, refunded_at::text as refunded_at
       from public.client_payment_refunds
       where payment_id = $1 and status = 'RECORDED'
       order by refunded_at`,
      [paymentId],
    );

    // Every signature the payment ever collected, including ones whose request
    // was later revoked: what was signed happened, whatever came after.
    const signatures = await db.query<ClientPaymentSignature>(
      `select id, confirmed_at::text as confirmed_at, statement_version, statement_text,
              request_revoked_at::text as request_revoked_at,
              payment_amount_minor::int as payment_amount_minor,
              base_amount_minor::int as base_amount_minor,
              extra_minor::int as extra_minor,
              total_minor::int as total_minor,
              payment_method_display, payment_paid_at::text as payment_paid_at,
              matches_allocations
       from public.client_payment_confirmations
       where payment_id = $1
       order by confirmed_at desc`,
      [paymentId],
    );

    return {
      id: record.id,
      amount_minor: record.amount_minor,
      extra_minor: record.extra_minor,
      extra_refunded_minor: record.extra_refunded_minor,
      paid_at: record.paid_at,
      method_code: record.method_code,
      method_name: record.method_name,
      refunded_minor: record.refunded_minor,
      allocated_minor: record.allocated_minor,
      status: statusOf(record),
      is_voided: record.status === 'VOIDED',
      historical: record.historical,
      date_precision: record.date_precision,
      month_total: record.month_total,
      open_request_id: record.open_request_id,
      confirmed_at: record.confirmed_at,
      weeks,
      refunds,
      signatures,
    };
  });
}
