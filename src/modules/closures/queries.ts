import 'server-only';

import { query, type Session } from '@/shared/auth';
import { addMonths, monthKeyOf, monthStart, todayInWorkspace, type DateOnly } from '@/shared/dates';

export interface MonthSummary {
  month: DateOnly;
  generated_minor: number;
  collected_minor: number;
  outstanding_minor: number;
  overpaid_minor: number;
  gross_received_minor: number;
  refunds_minor: number;
  cash_received_minor: number;
  received_by_method: Record<string, number>;
  income_minor: number;
  refund_transactions_minor: number;
  expenses_minor: number;
  adjustments_minor: number;
  net_minor: number;
  income_by_source: Record<string, number>;
  expenses_by_category: Record<string, number>;
  account_balances: Record<string, number>;
  periods: Array<{
    id: string;
    starts_on: DateOnly;
    ends_on: DateOnly;
    due_minor: number;
    allocated_minor: number;
    status: string;
  }>;
}

export interface ClosureRow {
  id: string;
  month: DateOnly;
  status: 'CLOSED' | 'REOPENED';
  closed_at: string;
  closed_by_name: string | null;
  reopened_at: string | null;
  generated_minor: number;
  collected_minor: number;
  outstanding_minor: number;
  income_minor: number;
  expenses_minor: number;
  net_minor: number;
  /** `month_summary` exactly as it was when the month was closed. */
  snapshot: MonthSummary | null;
}

export interface ClosureEvent {
  id: string;
  event: 'CLOSED' | 'REOPENED';
  actor_name: string | null;
  reason: string | null;
  created_at: string;
}

export interface ChecklistItem {
  code: string;
  severity: 'blocker' | 'warning';
  message: string;
  count?: number;
  amount_minor?: number;
}

export interface CloseChecklist {
  month: DateOnly;
  can_close: boolean;
  items: ChecklistItem[];
}

export interface ClosureView {
  month: string;
  today: DateOnly;
  /** The figures the page shows: the closing snapshot for a CLOSED month, live otherwise. */
  summary: MonthSummary;
  /** Where `summary` comes from. */
  summarySource: 'snapshot' | 'live';
  /** The live figures, always; equal to `summary` unless the month is closed. */
  live: MonthSummary;
  /** For a closed month whose live figures moved since the close (a late payment): the differences, or null. */
  drift: Array<{ key: keyof MonthSummary; snapshot: number; live: number }> | null;
  checklist: CloseChecklist;
  closure: ClosureRow | null;
  events: ClosureEvent[];
  closures: ClosureRow[];
  availableMonths: string[];
}

const CLOSURE_COLUMNS = `
  c.id, c.month::text as month, c.status::text as status,
  c.closed_at::text as closed_at, p.display_name as closed_by_name,
  c.reopened_at::text as reopened_at,
  c.generated_minor::int as generated_minor,
  c.collected_minor::int as collected_minor,
  c.outstanding_minor::int as outstanding_minor,
  c.income_minor::int as income_minor,
  c.expenses_minor::int as expenses_minor,
  c.net_minor::int as net_minor,
  c.snapshot
`;

const DRIFT_KEYS = [
  'generated_minor',
  'collected_minor',
  'outstanding_minor',
  'overpaid_minor',
  'cash_received_minor',
  'income_minor',
  'expenses_minor',
  'net_minor',
] as const satisfies ReadonlyArray<keyof MonthSummary>;

/** The headline figures that differ between the closing snapshot and the live summary. */
export function summaryDrift(snapshot: MonthSummary, live: MonthSummary): Array<{ key: keyof MonthSummary; snapshot: number; live: number }> {
  const out: Array<{ key: keyof MonthSummary; snapshot: number; live: number }> = [];
  for (const key of DRIFT_KEYS) {
    const a = Number(snapshot[key] ?? 0);
    const b = Number(live[key] ?? 0);
    if (a !== b) out.push({ key, snapshot: a, live: b });
  }
  return out;
}

export async function getClosureView(session: Session, monthKey?: string): Promise<ClosureView> {
  const today = todayInWorkspace(new Date(), session.timezone);
  // Default to the previous month: that is the one you actually close (§265).
  const month = monthKey ?? monthKeyOf(addMonths(today, -1));

  return query(session, async (db) => {
    const summary = await db.rpc<MonthSummary>('public.month_summary', [session.workspaceId, monthStart(month)]);
    const checklist = await db.rpc<CloseChecklist>('public.month_close_checklist', [session.workspaceId, monthStart(month)]);

    const closure = await db.one<ClosureRow>(
      `select ${CLOSURE_COLUMNS}
       from public.monthly_closures c
       left join public.profiles p on p.id = c.closed_by
       where c.workspace_id = $1 and c.month = $2::date`,
      [session.workspaceId, monthStart(month)],
    );

    const events = closure
      ? await db.query<ClosureEvent>(
          `select e.id, e.event::text as event, p.display_name as actor_name, e.reason,
                  e.created_at::text as created_at
           from public.monthly_closure_events e
           left join public.profiles p on p.id = e.actor_user_id
           where e.closure_id = $1
           order by e.created_at desc`,
          [closure.id],
        )
      : [];

    const closures = await db.query<ClosureRow>(
      `select ${CLOSURE_COLUMNS}
       from public.monthly_closures c
       left join public.profiles p on p.id = c.closed_by
       where c.workspace_id = $1
       order by c.month desc
       limit 24`,
      [session.workspaceId],
    );

    const months = await db.query<{ month: string }>(
      `select distinct to_char(month_key, 'YYYY-MM') as month
       from public.billing_periods where workspace_id = $1
       union
       select distinct to_char(occurred_on, 'YYYY-MM') as month
       from public.finance_transactions where workspace_id = $1
       order by 1 desc
       limit 24`,
      [session.workspaceId],
    );

    // A closed month shows the photograph taken at the close (§FIX 6): the
    // numbers the closure was signed off with, never silently mixed with
    // what the tables say today. What moved since is listed apart.
    const snapshot = closure?.status === 'CLOSED' ? closure.snapshot : null;
    const drift = snapshot ? summaryDrift(snapshot, summary) : null;

    return {
      month,
      today,
      summary: snapshot ?? summary,
      summarySource: snapshot ? 'snapshot' : 'live',
      live: summary,
      drift: drift && drift.length > 0 ? drift : null,
      checklist,
      closure: closure ?? null,
      events,
      closures,
      availableMonths: months.map((row) => row.month),
    };
  });
}
