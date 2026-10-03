/**
 * The financial invariants, as SQL.
 *
 * They were already asserted by `tests/integration/invariants.test.ts`; they
 * live here as well so a restore, a preflight or a nervous operator can ask the
 * same questions of a real database. Every query must return zero rows.
 */

import type { Client } from 'pg';

export interface Invariant {
  /** The rule, and where it is written down. */
  name: string;
  sql: string;
}

export const INVARIANTS: readonly Invariant[] = [
  {
    name: 'cached period status equals the derived status',
    sql: `select bp.id from public.billing_periods bp
          where bp.status is distinct from
                app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at)`,
  },
  {
    name: 'no payment is allocated beyond its own amount (F-1)',
    sql: `select id from public.payments p where app.payment_allocated(p.id) > p.amount_minor`,
  },
  {
    name: 'no payment is refunded beyond its own amount (F-2)',
    sql: `select id from public.payments p
          where p.kind = 'PAYMENT' and app.payment_refunded(p.id) > p.amount_minor`,
  },
  {
    name: 'every account balance equals its remaining funding lots (F-9)',
    sql: `select a.id from public.accounts a
          join lateral (
            select coalesce(sum(e.amount_minor), 0) as balance
            from public.finance_entries e
            join public.finance_transactions t on t.id = e.transaction_id
            where e.account_id = a.id and t.status = 'ACTIVE'
          ) b on true
          join lateral (
            select coalesce(sum(fl.amount_minor - app.lot_consumed(fl.id)), 0) as lots
            from public.funding_lots fl
            where fl.account_id = a.id and fl.status = 'ACTIVE'
          ) l on true
          where b.balance <> l.lots`,
  },
  {
    name: 'every outflow is fully funded (F-6)',
    sql: `select e.id from public.finance_entries e
          join public.finance_transactions t on t.id = e.transaction_id
          where e.amount_minor < 0 and t.status = 'ACTIVE'
            and app.entry_funded(e.id) <> -e.amount_minor`,
  },
  {
    name: 'no funding lot is over-consumed (F-7)',
    sql: `select id from public.funding_lots l where app.lot_consumed(l.id) > l.amount_minor`,
  },
  {
    name: 'every billing period belongs to exactly one month: the one it starts in (0053)',
    sql: `select id from public.billing_periods
          where month_key <> date_trunc('month', starts_on::timestamp)::date`,
  },
  {
    name: 'at most one live publication per report (ADR-010)',
    sql: `select report_id from public.weekly_report_versions
          where status = 'PUBLISHED' group by report_id having count(*) > 1`,
  },
  {
    name: 'every table has RLS enabled',
    sql: `select * from app.tables_without_rls()`,
  },
  {
    name: 'every table has at least one policy',
    sql: `select * from app.tables_without_policies()`,
  },
] as const;

export interface InvariantFailure {
  name: string;
  rows: number;
}

/** Runs every invariant and returns the ones that found rows. */
export async function checkInvariants(client: Client): Promise<InvariantFailure[]> {
  const failures: InvariantFailure[] = [];
  for (const invariant of INVARIANTS) {
    const result = await client.query(invariant.sql);
    if (result.rowCount) failures.push({ name: invariant.name, rows: result.rowCount });
  }
  return failures;
}
