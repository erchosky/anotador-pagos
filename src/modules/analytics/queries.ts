import 'server-only';

import { query, type Session } from '@/shared/auth';
import { monthKeyOf, monthStart, todayInWorkspace, type DateOnly } from '@/shared/dates';
import { resolveRange, type DateRange, type RangeKey } from './range';

export * from './range';

export interface MonthlyPoint {
  month: DateOnly;
  generated_minor: number;
  /** Σ min(allocated, due) per week: never more than the weeks owed (0040). */
  collected_minor: number;
  outstanding_minor: number;
  overpaid_minor: number;
  cash_received_minor: number;
  income_minor: number;
  expenses_minor: number;
  net_minor: number;
  week_count: number;
}

export interface BreakdownRow {
  id: string;
  name: string;
  amount_minor: number;
  transaction_count: number;
}

export interface AgreementHealth {
  weeks_total: number;
  weeks_paid: number;
  weeks_outstanding: number;
  weeks_on_time: number;
  average_delay_days: number | null;
  longest_delay_days: number | null;
  outstanding_minor: number;
  oldest_outstanding_on: DateOnly | null;
}

export interface AnalyticsData {
  range: DateRange;
  today: DateOnly;
  series: MonthlyPoint[];
  expensesByCategory: BreakdownRow[];
  health: AgreementHealth;
  totals: {
    generated_minor: number;
    collected_minor: number;
    outstanding_minor: number;
    overpaid_minor: number;
    income_minor: number;
    expenses_minor: number;
    net_minor: number;
  };
}

export async function getAnalytics(session: Session, rangeKey: RangeKey): Promise<AnalyticsData> {
  const today = todayInWorkspace(new Date(), session.timezone);
  const range = resolveRange(rangeKey, today);

  return query(session, async (db) => {
    // The series always covers whole months so the chart labels line up.
    const seriesFrom = monthStart(monthKeyOf(range.from));
    const series = await db.query<MonthlyPoint>(
      `select month::text as month,
              generated_minor::int as generated_minor,
              collected_minor::int as collected_minor,
              outstanding_minor::int as outstanding_minor,
              overpaid_minor::int as overpaid_minor,
              cash_received_minor::int as cash_received_minor,
              income_minor::int as income_minor,
              expenses_minor::int as expenses_minor,
              net_minor::int as net_minor,
              week_count
       from public.monthly_series($1, $2::date, $3::date)`,
      [session.workspaceId, seriesFrom, range.to],
    );

    const expensesByCategory = await db.query<BreakdownRow>(
      `select category_id as id, name, amount_minor::int as amount_minor, transaction_count
       from public.expenses_by_category($1, $2::date, $3::date)`,
      [session.workspaceId, range.from, range.to],
    );

    const health = await db.rpc<AgreementHealth>('public.agreement_health', [session.workspaceId]);

    const totals = series.reduce(
      (sum, point) => ({
        generated_minor: sum.generated_minor + point.generated_minor,
        collected_minor: sum.collected_minor + point.collected_minor,
        outstanding_minor: sum.outstanding_minor + point.outstanding_minor,
        overpaid_minor: sum.overpaid_minor + point.overpaid_minor,
        income_minor: sum.income_minor + point.income_minor,
        expenses_minor: sum.expenses_minor + point.expenses_minor,
        net_minor: sum.net_minor + point.net_minor,
      }),
      { generated_minor: 0, collected_minor: 0, outstanding_minor: 0, overpaid_minor: 0, income_minor: 0, expenses_minor: 0, net_minor: 0 },
    );

    return { range, today, series, expensesByCategory, health, totals };
  });
}
