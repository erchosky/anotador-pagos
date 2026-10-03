import 'server-only';

import { query, type Session } from '@/shared/auth';
import { isMonthKey, todayInWorkspace, type DateOnly, type MonthKey } from '@/shared/dates';

/**
 * The OWNER's extras: what the CLIENT added voluntarily on top of payments
 * (0054). Everything here is read from `payment_extras` and
 * `extras_summary`, which are the same rows the ledger books under the
 * `EXTRA` source; nothing is recomputed or stored on this side.
 */
export interface ExtraRow {
  payment_id: string;
  paid_at: string;
  status: 'RECORDED' | 'VOIDED';
  base_amount_minor: number;
  extra_minor: number;
  total_minor: number;
  extra_refunded_minor: number;
  payment_method: string | null;
  method_code: string | null;
  confirmed_at: string | null;
  confirmation_id: string | null;
  periods: Array<{ billing_period_id: string; starts_on: DateOnly; ends_on: DateOnly; allocated_minor: number }>;
}

export interface ExtrasSummary {
  month_minor: number;
  year_minor: number;
  total_minor: number;
  count: number;
}

export interface ExtrasFilters {
  /** `YYYY-MM` */
  month?: string;
  /** `YYYY` */
  year?: string;
  methodCode?: string;
}

export interface ExtrasPage {
  today: DateOnly;
  summary: ExtrasSummary;
  rows: ExtraRow[];
  methods: Array<{ code: string; name: string }>;
  years: string[];
  months: MonthKey[];
}

const YEAR = /^\d{4}$/;

export async function getExtrasPage(session: Session, filters: ExtrasFilters): Promise<ExtrasPage> {
  const today = todayInWorkspace(new Date(), session.timezone);
  const month = isMonthKey(filters.month) ? filters.month : null;
  const year = filters.year && YEAR.test(filters.year) ? filters.year : null;
  const methodCode = filters.methodCode && /^[A-Z_]{2,32}$/.test(filters.methodCode) ? filters.methodCode : null;

  return query(session, async (db) => {
    const summary =
      (await db.rpc<ExtrasSummary>('public.extras_summary', [session.workspaceId, today])) ?? { month_minor: 0, year_minor: 0, total_minor: 0, count: 0 };

    const rows = await db.query<ExtraRow>(
      `select x.payment_id, x.paid_at::text as paid_at, x.status::text as status,
              x.base_amount_minor::int as base_amount_minor, x.extra_minor::int as extra_minor, x.total_minor::int as total_minor,
              x.extra_refunded_minor::int as extra_refunded_minor,
              x.payment_method, x.method_code, x.confirmed_at::text as confirmed_at, x.confirmation_id, x.periods
       from public.payment_extras x
       where x.workspace_id = $1
         and ($2::text is null or to_char(x.paid_at at time zone $5, 'YYYY-MM') = $2)
         and ($3::text is null or to_char(x.paid_at at time zone $5, 'YYYY') = $3)
         and ($4::text is null or x.method_code = $4)
       order by x.paid_at desc, x.payment_id
       limit 200`,
      [session.workspaceId, month, year, methodCode, session.timezone],
    );

    const methods = await db.query<{ code: string; name: string }>(
      `select code, name from public.payment_methods where workspace_id = $1 order by sort_order, name`,
      [session.workspaceId],
    );

    const spans = await db.query<{ month: string }>(
      `select distinct to_char(x.paid_at at time zone $2, 'YYYY-MM') as month
       from public.payment_extras x where x.workspace_id = $1 order by 1 desc`,
      [session.workspaceId, session.timezone],
    );
    const months = spans.map((s) => s.month);
    const years = [...new Set(months.map((m) => m.slice(0, 4)))];

    return { today, summary, rows, methods, years, months };
  });
}
