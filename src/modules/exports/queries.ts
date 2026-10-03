import 'server-only';

import { query, type Session } from '@/shared/auth';
import { monthStart, type DateOnly, type DatePrecision } from '@/shared/dates';
import type { MonthSummary } from '@/modules/closures/queries';

/**
 * Data gathering for exports.
 *
 * Every export re-applies the projection of the requesting role: the CLIENT
 * report is built from `client_*` views only, so a private figure cannot leak
 * into a file (EXPORTS.md, §220).
 */

export interface ProfessionalReportData {
  month: string;
  /** The workspace's timezone: a payment's date is a date only inside it. */
  timezone: string;
  workspaceName: string;
  agreementName: string;
  clientName: string | null;
  generatedMinor: number;
  paidMinor: number;
  outstandingMinor: number;
  weeks: Array<{
    starts_on: DateOnly;
    ends_on: DateOnly;
    amount_due_minor: number;
    paid_minor: number;
    status: string;
    title: string | null;
    published_at: string | null;
  }>;
  payments: Array<{ paid_at: string; date_precision: DatePrecision; month_total: boolean; amount_minor: number; method: string | null; kind: string }>;
}

/** What the exports sign as: the workspace's own name, never a constant. */
export async function getWorkspaceName(session: Session): Promise<string> {
  const row = await query(session, (db) =>
    db.one<{ name: string }>('select name from public.workspaces where id = $1', [session.workspaceId]),
  );
  return row?.name ?? 'Anotador Pagos';
}

/** The professional report: identical content for either role, by construction. */
export async function getProfessionalReportData(session: Session, month: string): Promise<ProfessionalReportData> {
  return query(session, async (db) => {
    const workspace = await db.one<{ name: string }>('select name from public.workspaces where id = $1', [
      session.workspaceId,
    ]);

    const agreement = await db.one<{ name: string; client_name: string | null }>(
      `select a.name, p.display_name as client_name
       from public.client_agreements a
       left join public.profiles p on p.id = (
         select client_user_id from public.agreements where id = a.id
       )
       where a.workspace_id = $1
       limit 1`,
      [session.workspaceId],
    );

    const weeks = await db.query<ProfessionalReportData['weeks'][number]>(
      `select p.starts_on::text as starts_on, p.ends_on::text as ends_on,
              p.amount_due_minor::int as amount_due_minor,
              p.paid_minor::int as paid_minor,
              p.status::text as status,
              v.title, v.published_at::text as published_at
       from public.client_billing_periods p
       left join public.client_weekly_publications v on v.billing_period_id = p.id
       where to_char(p.month_key, 'YYYY-MM') = $1
       order by p.starts_on`,
      [month],
    );

    // The month of a payment is a month in the workspace's timezone, never in
    // the server's: a payment at 00:30 on the 1st in Madrid is still the 30th in UTC.
    const payments = await db.query<ProfessionalReportData['payments'][number]>(
      `select paid_at::text as paid_at, date_precision, month_total, amount_minor::int as amount_minor,
              payment_method as method, kind::text as kind
       from public.client_payments
       where to_char(paid_at at time zone $2, 'YYYY-MM') = $1
       order by paid_at`,
      [month, session.timezone],
    );

    // Week by week: an overpaid week never covers an unpaid one (§5).
    const totals = weeks.reduce(
      (sum, week) => ({
        generated: sum.generated + week.amount_due_minor,
        paid: sum.paid + Math.min(week.paid_minor, week.amount_due_minor),
        outstanding: sum.outstanding + Math.max(week.amount_due_minor - week.paid_minor, 0),
      }),
      { generated: 0, paid: 0, outstanding: 0 },
    );

    return {
      month,
      timezone: session.timezone,
      workspaceName: workspace?.name ?? 'Anotador Pagos',
      agreementName: agreement?.name ?? 'Acuerdo',
      clientName: agreement?.client_name ?? null,
      generatedMinor: totals.generated,
      paidMinor: totals.paid,
      outstandingMinor: totals.outstanding,
      weeks,
      payments,
    };
  });
}

export interface PrivateFinanceData {
  month: string;
  summary: MonthSummary;
  transactions: Array<{
    occurred_on: DateOnly;
    type: string;
    description: string | null;
    category: string | null;
    source: string | null;
    accounts: string;
    gross_minor: number;
    fee_minor: number;
    net_minor: number;
  }>;
  accounts: Array<{ name: string; balance_minor: number }>;
}

/** OWNER only: the private finance report the CLIENT can never reach (§112). */
export async function getPrivateFinanceData(session: Session, month: string): Promise<PrivateFinanceData> {
  return query(session, async (db) => {
    const summary = await db.rpc<MonthSummary>('public.month_summary', [session.workspaceId, monthStart(month)]);

    const transactions = await db.query<PrivateFinanceData['transactions'][number]>(
      `select t.occurred_on::text as occurred_on, t.type::text as type, t.description,
              c.name as category, s.name as source,
              coalesce(string_agg(distinct a.name, ' → '), '') as accounts,
              t.gross_amount_minor::int as gross_minor,
              t.fee_amount_minor::int as fee_minor,
              t.net_amount_minor::int as net_minor
       from public.finance_transactions t
       left join public.expense_categories c on c.id = t.category_id
       left join public.income_sources s on s.id = t.source_id
       left join public.finance_entries e on e.transaction_id = t.id
       left join public.accounts a on a.id = e.account_id
       where t.workspace_id = $1 and t.status = 'ACTIVE'
         and to_char(t.occurred_on, 'YYYY-MM') = $2
       group by t.id, c.name, s.name
       order by t.occurred_on, t.created_at`,
      [session.workspaceId, month],
    );

    const accounts = await db.query<{ name: string; balance_minor: number }>(
      `select name, balance_minor::int as balance_minor
       from public.account_balances
       where workspace_id = $1
       order by name`,
      [session.workspaceId],
    );

    return { month, summary, transactions, accounts };
  });
}

export interface WorkbookData {
  from: DateOnly;
  to: DateOnly;
  summary: Array<{ month: string; label: string; value: number }>;
  income: PrivateFinanceData['transactions'];
  expenses: PrivateFinanceData['transactions'];
  payments: Array<{
    paid_at: string;
    date_precision: DatePrecision;
    month_total: boolean;
    kind: string;
    amount_minor: number;
    method: string | null;
    account: string | null;
    reference: string | null;
    allocated_minor: number;
  }>;
  weeks: Array<{
    starts_on: DateOnly;
    ends_on: DateOnly;
    month_key: DateOnly;
    amount_due_minor: number;
    allocated_minor: number;
    status: string;
  }>;
  accounts: Array<{ name: string; type: string; balance_minor: number }>;
  categories: Array<{ name: string; amount_minor: number; transaction_count: number }>;
  allocations: Array<{
    paid_at: string;
    starts_on: DateOnly;
    ends_on: DateOnly;
    amount_minor: number;
    kind: string;
  }>;
}

export async function getWorkbookData(session: Session, from: DateOnly, to: DateOnly): Promise<WorkbookData> {
  return query(session, async (db) => {
    const series = await db.query<{
      month: string;
      generated_minor: number;
      collected_minor: number;
      outstanding_minor: number;
      overpaid_minor: number;
      income_minor: number;
      expenses_minor: number;
      net_minor: number;
    }>(
      `select month::text as month, generated_minor::int as generated_minor,
              collected_minor::int as collected_minor, outstanding_minor::int as outstanding_minor,
              overpaid_minor::int as overpaid_minor, income_minor::int as income_minor,
              expenses_minor::int as expenses_minor, net_minor::int as net_minor
       from public.monthly_series($1, $2::date, $3::date)`,
      [session.workspaceId, from, to],
    );

    const movements = await db.query<PrivateFinanceData['transactions'][number] & { kind: string }>(
      `select t.occurred_on::text as occurred_on, t.type::text as type, t.type::text as kind,
              t.description, c.name as category, s.name as source,
              coalesce(string_agg(distinct a.name, ' → '), '') as accounts,
              t.gross_amount_minor::int as gross_minor,
              t.fee_amount_minor::int as fee_minor,
              t.net_amount_minor::int as net_minor
       from public.finance_transactions t
       left join public.expense_categories c on c.id = t.category_id
       left join public.income_sources s on s.id = t.source_id
       left join public.finance_entries e on e.transaction_id = t.id
       left join public.accounts a on a.id = e.account_id
       where t.workspace_id = $1 and t.status = 'ACTIVE'
         and t.occurred_on between $2::date and $3::date
       group by t.id, c.name, s.name
       order by t.occurred_on`,
      [session.workspaceId, from, to],
    );

    const payments = await db.query<WorkbookData['payments'][number]>(
      `select p.paid_at::text as paid_at, p.date_precision, p.month_total, p.kind::text as kind,
              p.amount_minor::int as amount_minor,
              pm.name as method, a.name as account, p.reference,
              app.payment_allocated(p.id)::int as allocated_minor
       from public.payments p
       left join public.payment_methods pm on pm.id = p.payment_method_id
       left join public.accounts a on a.id = p.destination_account_id
       where p.workspace_id = $1 and p.status = 'RECORDED'
         and (p.paid_at at time zone $4)::date between $2::date and $3::date
       order by p.paid_at`,
      [session.workspaceId, from, to, session.timezone],
    );

    const weeks = await db.query<WorkbookData['weeks'][number]>(
      `select bp.starts_on::text as starts_on, bp.ends_on::text as ends_on,
              bp.month_key::text as month_key,
              bp.amount_due_minor::int as amount_due_minor,
              al.net::int as allocated_minor,
              app.billing_status(bp.amount_due_minor, al.net, bp.voided_at)::text as status
       from public.billing_periods bp
       cross join lateral (
         select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
         from public.payment_allocations pa
         join public.payments p on p.id = pa.payment_id
         where pa.billing_period_id = bp.id and p.status = 'RECORDED'
       ) al
       where bp.workspace_id = $1 and bp.ends_on between $2::date and $3::date
       order by bp.starts_on`,
      [session.workspaceId, from, to],
    );

    const accounts = await db.query<WorkbookData['accounts'][number]>(
      `select name, type::text as type, balance_minor::int as balance_minor
       from public.account_balances where workspace_id = $1 order by name`,
      [session.workspaceId],
    );

    const categories = await db.query<WorkbookData['categories'][number]>(
      `select name, amount_minor::int as amount_minor, transaction_count
       from public.expenses_by_category($1, $2::date, $3::date)`,
      [session.workspaceId, from, to],
    );

    const allocations = await db.query<WorkbookData['allocations'][number]>(
      `select p.paid_at::text as paid_at, bp.starts_on::text as starts_on, bp.ends_on::text as ends_on,
              pa.amount_minor::int as amount_minor, pa.kind::text as kind
       from public.payment_allocations pa
       join public.payments p on p.id = pa.payment_id
       join public.billing_periods bp on bp.id = pa.billing_period_id
       where pa.workspace_id = $1 and bp.ends_on between $2::date and $3::date
       order by p.paid_at, bp.starts_on`,
      [session.workspaceId, from, to],
    );

    const summary = series.flatMap((row) => [
      { month: row.month, label: 'Generado', value: row.generated_minor },
      { month: row.month, label: 'Pagado', value: row.collected_minor },
      { month: row.month, label: 'Pendiente', value: row.outstanding_minor },
      { month: row.month, label: 'Pagado de más', value: row.overpaid_minor },
      { month: row.month, label: 'Ingresos', value: row.income_minor },
      { month: row.month, label: 'Gastos', value: row.expenses_minor },
      { month: row.month, label: 'Neto', value: row.net_minor },
    ]);

    return {
      from,
      to,
      summary,
      income: movements.filter((row) => row.type === 'INCOME' || row.type === 'OPENING'),
      expenses: movements.filter((row) => row.type === 'EXPENSE'),
      payments,
      weeks,
      accounts,
      categories,
      allocations,
    };
  });
}
