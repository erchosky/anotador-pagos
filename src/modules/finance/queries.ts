import 'server-only';

import { query, type Session } from '@/shared/auth';
import { monthKeyOf, todayInWorkspace, type DateOnly } from '@/shared/dates';

export interface AccountRow {
  id: string;
  name: string;
  type: string;
  icon: string | null;
  balance_minor: number;
  archived_at: string | null;
}

export interface TransactionRow {
  id: string;
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'ADJUSTMENT' | 'OPENING' | 'REFUND' | 'REVERSAL';
  occurred_on: DateOnly;
  description: string | null;
  gross_amount_minor: number;
  fee_amount_minor: number;
  net_amount_minor: number;
  category_name: string | null;
  source_name: string | null;
  account_names: string[];
  status: 'ACTIVE' | 'VOIDED';
  payment_id: string | null;
  created_at: string;
  has_attachments: boolean;
}

export interface CatalogueItem {
  id: string;
  name: string;
  icon: string | null;
  archived_at: string | null;
  usage_count: number;
}

export interface SourceFunds {
  source_id: string;
  name: string;
  remaining_minor: number;
}

/** The account the last expense came out of, so the form opens on it. */
export async function getLastExpenseAccount(session: Session): Promise<string | null> {
  return query(session, async (db) => {
    const row = await db.one<{ account_id: string }>(
      `select e.account_id
       from public.finance_transactions t
       join public.finance_entries e on e.transaction_id = t.id
       where t.workspace_id = $1 and t.type = 'EXPENSE' and t.status = 'ACTIVE'
       order by t.occurred_on desc, t.created_at desc
       limit 1`,
      [session.workspaceId],
    );
    return row?.account_id ?? null;
  });
}

export async function listAccounts(session: Session, includeArchived = false): Promise<AccountRow[]> {
  return query(session, (db) =>
    db.query<AccountRow>(
      `select a.id, a.name, a.type::text as type, a.icon,
              coalesce(b.balance_minor, 0)::int as balance_minor,
              a.archived_at::text as archived_at
       from public.accounts a
       left join public.account_balances b on b.account_id = a.id
       where a.workspace_id = $1 and ($2 or a.archived_at is null)
       order by a.sort_order, a.name`,
      [session.workspaceId, includeArchived],
    ),
  );
}

export interface TransactionFilters {
  type?: string;
  accountId?: string;
  categoryId?: string;
  sourceId?: string;
  month?: string;
  search?: string;
  /** Keyset cursor: `occurred_on|created_at|id` of the last row shown. */
  cursor?: string;
  limit?: number;
}

const TRANSACTION_SELECT = `
  select t.id, t.type::text as type, t.occurred_on::text as occurred_on, t.description,
         t.gross_amount_minor::int as gross_amount_minor,
         t.fee_amount_minor::int as fee_amount_minor,
         t.net_amount_minor::int as net_amount_minor,
         c.name as category_name, s.name as source_name,
         coalesce(array_agg(distinct a.name) filter (where a.name is not null), '{}') as account_names,
         t.status::text as status, t.payment_id, t.created_at::text as created_at,
         exists (select 1 from public.attachment_links l
                  where l.entity_type = 'FINANCE_TRANSACTION' and l.entity_id = t.id) as has_attachments
  from public.finance_transactions t
  left join public.expense_categories c on c.id = t.category_id
  left join public.income_sources s on s.id = t.source_id
  left join public.finance_entries e on e.transaction_id = t.id
  left join public.accounts a on a.id = e.account_id`;

export const TRANSACTIONS_PER_PAGE = 50;

export interface TransactionsPage {
  transactions: TransactionRow[];
  nextCursor: string | null;
  total: number;
}

function decodeCursor(cursor: string | undefined): { occurredOn: string; createdAt: string; id: string } | null {
  if (!cursor) return null;
  const [occurredOn, createdAt, id] = cursor.split('|');
  if (!occurredOn || !createdAt || !id) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(occurredOn) || Number.isNaN(Date.parse(createdAt)) || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  return { occurredOn, createdAt, id };
}

/**
 * Movements, filtered and paged. Every filter combines with every other one:
 * search narrows the type, the type narrows the category, and changing one
 * never resets the rest (§13.5). Keyset pagination instead of `limit 100`.
 */
export async function listTransactions(
  session: Session,
  filters: TransactionFilters = {},
): Promise<TransactionsPage> {
  const cursor = decodeCursor(filters.cursor);
  const limit = filters.limit ?? TRANSACTIONS_PER_PAGE;

  return query(session, async (db) => {
    const predicate = `
         t.workspace_id = $1
         and ($2::text is null or t.type::text = $2)
         and ($3::uuid is null or exists (
               select 1 from public.finance_entries fe
               where fe.transaction_id = t.id and fe.account_id = $3))
         and ($4::uuid is null or t.category_id = $4)
         and ($5::uuid is null or t.source_id = $5)
         and ($6::text is null or to_char(t.occurred_on, 'YYYY-MM') = $6)
         and ($7::text is null or t.description ilike '%' || $7 || '%' or t.notes ilike '%' || $7 || '%')`;
    const values = [
      session.workspaceId,
      filters.type ?? null,
      filters.accountId ?? null,
      filters.categoryId ?? null,
      filters.sourceId ?? null,
      filters.month ?? null,
      filters.search ?? null,
    ];

    const rows = await db.query<TransactionRow>(
      `${TRANSACTION_SELECT}
       where ${predicate}
         and ($8::date is null or (t.occurred_on, t.created_at, t.id) < ($8::date, $9::timestamptz, $10::uuid))
       group by t.id, c.name, s.name
       order by t.occurred_on desc, t.created_at desc, t.id desc
       limit ${limit + 1}`,
      [...values, cursor?.occurredOn ?? null, cursor?.createdAt ?? null, cursor?.id ?? null],
    );
    const total = await db.one<{ count: number }>(
      `select count(*)::int as count from public.finance_transactions t where ${predicate}`,
      values,
    );

    const hasMore = rows.length > limit;
    const transactions = hasMore ? rows.slice(0, limit) : rows;
    const last = transactions[transactions.length - 1];
    return {
      transactions,
      nextCursor: hasMore && last ? `${last.occurred_on}|${last.created_at}|${last.id}` : null,
      total: total?.count ?? 0,
    };
  });
}

export async function listCategories(session: Session): Promise<CatalogueItem[]> {
  return query(session, (db) =>
    db.query<CatalogueItem>(
      `select c.id, c.name, c.icon, c.archived_at::text as archived_at,
              (select count(*) from public.finance_transactions t where t.category_id = c.id)::int as usage_count
       from public.expense_categories c
       where c.workspace_id = $1
       order by c.archived_at nulls first, c.sort_order, c.name`,
      [session.workspaceId],
    ),
  );
}

/**
 * Available funds per source, grouped by account, in a single round trip: one
 * transaction for a page that renders every account (§164).
 */
export async function listSourceFundsByAccount(session: Session): Promise<Record<string, SourceFunds[]>> {
  const rows = await query(session, (db) =>
    db.query<SourceFunds & { account_id: string }>(
      `select f.account_id, f.source_id, s.name, sum(f.remaining_minor)::int as remaining_minor
       from public.source_available_funds f
       join public.income_sources s on s.id = f.source_id
       where f.workspace_id = $1
       group by f.account_id, f.source_id, s.name
       having sum(f.remaining_minor) > 0
       order by f.account_id, 4 desc`,
      [session.workspaceId],
    ),
  );

  const byAccount: Record<string, SourceFunds[]> = {};
  for (const row of rows) {
    (byAccount[row.account_id] ??= []).push({
      source_id: row.source_id,
      name: row.name,
      remaining_minor: row.remaining_minor,
    });
  }
  return byAccount;
}

export interface FinanceOverview {
  month: string;
  today: DateOnly;
  accounts: AccountRow[];
  totalBalanceMinor: number;
  monthIncomeMinor: number;
  monthExpensesMinor: number;
  monthRefundsMinor: number;
  recent: TransactionRow[];
}

export async function getFinanceOverview(session: Session): Promise<FinanceOverview> {
  const today = todayInWorkspace(new Date(), session.timezone);
  const month = monthKeyOf(today);

  // One transaction: separate ones meant one connection and one round-trip
  // setup per query for a single screen.
  const { accounts, recent, totals } = await query(session, async (db) => {
    const accounts = await db.query<AccountRow>(
      `select a.id, a.name, a.type::text as type, a.icon,
              coalesce(b.balance_minor, 0)::int as balance_minor,
              a.archived_at::text as archived_at
       from public.accounts a
       left join public.account_balances b on b.account_id = a.id
       where a.workspace_id = $1 and a.archived_at is null
       order by a.sort_order, a.name`,
      [session.workspaceId],
    );
    const recent = await db.query<TransactionRow>(
      `${TRANSACTION_SELECT}
       where t.workspace_id = $1
       group by t.id, c.name, s.name
       order by t.occurred_on desc, t.created_at desc
       limit 8`,
      [session.workspaceId],
    );
    const totals = await db.one<{ income: number; expenses: number; refunds: number }>(
      `select coalesce(sum(net_amount_minor) filter (where type = 'INCOME'), 0)::int as income,
              coalesce(sum(net_amount_minor) filter (where type = 'EXPENSE'), 0)::int as expenses,
              coalesce(sum(net_amount_minor) filter (where type = 'REFUND'), 0)::int as refunds
       from public.finance_transactions
       where workspace_id = $1 and status = 'ACTIVE' and to_char(occurred_on, 'YYYY-MM') = $2`,
      [session.workspaceId, month],
    );
    return { accounts, recent, totals };
  });

  return {
    month,
    today,
    accounts,
    totalBalanceMinor: accounts.reduce((sum, account) => sum + account.balance_minor, 0),
    monthIncomeMinor: totals?.income ?? 0,
    monthExpensesMinor: totals?.expenses ?? 0,
    monthRefundsMinor: totals?.refunds ?? 0,
    recent,
  };
}

export interface TransactionDetail extends TransactionRow {
  notes: string | null;
  occurred_at: string;
  voided_at: string | null;
  entries: Array<{ account_id: string; account_name: string; amount_minor: number }>;
  funding: Array<{ source_name: string; amount_minor: number }>;
  payment: { id: string; kind: 'PAYMENT' | 'REFUND'; status: 'RECORDED' | 'VOIDED'; amount_minor: number } | null;
  audit: Array<{ at: string; event: string; summary: string | null }>;
}

/** One movement, with everything hanging off it: entries, funding, its payment, its audit (§34). */
export async function getTransaction(session: Session, transactionId: string): Promise<TransactionDetail | null> {
  return query(session, (db) =>
    db.one<TransactionDetail>(
      `select t.id, t.type::text as type, t.occurred_on::text as occurred_on, t.occurred_at::text as occurred_at,
              t.description, t.notes,
              t.gross_amount_minor::int as gross_amount_minor, t.fee_amount_minor::int as fee_amount_minor,
              t.net_amount_minor::int as net_amount_minor,
              c.name as category_name, s.name as source_name,
              coalesce((select array_agg(distinct a.name) from public.finance_entries e join public.accounts a on a.id = e.account_id
                         where e.transaction_id = t.id), '{}') as account_names,
              t.status::text as status, t.payment_id, t.created_at::text as created_at, t.voided_at::text as voided_at,
              exists (select 1 from public.attachment_links l where l.entity_type = 'FINANCE_TRANSACTION' and l.entity_id = t.id) as has_attachments,
              coalesce((select jsonb_agg(jsonb_build_object('account_id', a.id, 'account_name', a.name, 'amount_minor', e.amount_minor::int) order by e.amount_minor desc)
                         from public.finance_entries e join public.accounts a on a.id = e.account_id where e.transaction_id = t.id), '[]'::jsonb) as entries,
              coalesce((select jsonb_agg(jsonb_build_object('source_name', s2.name, 'amount_minor', b.amount_minor::int) order by b.amount_minor desc)
                         from public.expense_funding_breakdown b join public.income_sources s2 on s2.id = b.source_id
                         where b.transaction_id = t.id), '[]'::jsonb) as funding,
              (select jsonb_build_object('id', p.id, 'kind', p.kind::text, 'status', p.status::text, 'amount_minor', p.amount_minor::int)
                 from public.payments p where p.id = t.payment_id) as payment,
              coalesce((select jsonb_agg(jsonb_build_object('at', e.created_at::text, 'event', e.event_type, 'summary', e.summary) order by e.created_at)
                         from public.audit_events e
                         where e.workspace_id = t.workspace_id and e.entity_type = 'finance_transaction' and e.entity_id = t.id), '[]'::jsonb) as audit
       from public.finance_transactions t
       left join public.expense_categories c on c.id = t.category_id
       left join public.income_sources s on s.id = t.source_id
       where t.workspace_id = $1 and t.id = $2`,
      [session.workspaceId, transactionId],
    ),
  );
}
