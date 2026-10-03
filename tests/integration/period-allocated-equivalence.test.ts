import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { asService, asServiceAs, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld } from '../helpers/world';

/**
 * 0050 rewrote the three balance views to aggregate each week once instead
 * of calling `app.period_allocated(bp.id)` three times per row. The function
 * is still the reference; this test drives the tables through payments,
 * manual splits, reallocations, refunds and a void, then checks every row of
 * every view against the per-row function formula. Not a cent may differ.
 */
describe('balance views equal the per-row reference formula', () => {
  it('row by row, for the OWNER view, the CLIENT view and the CLIENT monthly summary', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-08-30');
    const periods = (await listPeriods(world)).map((p) => p.billing_period_id as string);
    const rpc = <T,>(sql: string, values: unknown[]) =>
      asUser(world.ownerId, async (c) => (await c.query<{ r: T }>(sql, values)).rows[0]!.r);
    const pay = (amount: number, plan: unknown, key = randomUUID()) =>
      rpc<{ payment_id: string }>('select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, $6::jsonb, $7) as r', [
        world.agreementId, amount, '2026-07-01T10:00:00Z', world.methods.paypal, world.accounts.paypal, plan ? JSON.stringify(plan) : null, key,
      ]);

    const a = await pay(15000, null); // oldest-first auto
    const b = await pay(9000, [{ billing_period_id: periods[2]!, amount_minor: 9000 }]); // overpaid week
    const c = await pay(4000, [{ billing_period_id: periods[3]!, amount_minor: 2000 }, { billing_period_id: periods[4]!, amount_minor: 2000 }]); // partials
    await pay(7500, null);
    await rpc('select public.reallocate_payment($1, $2::jsonb, null) as r', [a.payment_id, JSON.stringify([{ billing_period_id: periods[5]!, amount_minor: 7500 }, { billing_period_id: periods[6]!, amount_minor: 7500 }])]);
    await rpc('select public.record_refund($1, 3000::bigint, $2::timestamptz, null, $3) as r', [b.payment_id, '2026-07-05T10:00:00Z', randomUUID()]);
    await rpc('select public.void_payment($1, null, $2) as r', [c.payment_id, randomUUID()]);

    const mismatches = await asService((c) =>
      c.query<{ view: string; n: string }>(
        `select 'billing_period_balances' as view, count(*)::text as n
           from public.billing_period_balances v
          where v.allocated_minor <> app.period_allocated(v.billing_period_id)
             or v.outstanding_minor <> greatest(v.amount_due_minor - app.period_allocated(v.billing_period_id), 0)
             or v.status <> app.billing_status(v.amount_due_minor, app.period_allocated(v.billing_period_id), v.voided_at)`,
      ),
    );
    expect(mismatches.rows[0]!.n).toBe('0');
    const total = await asService((c) => c.query<{ n: string }>('select count(*)::text as n from public.billing_period_balances'));
    expect(Number(total.rows[0]!.n)).toBeGreaterThan(10);

    // The CLIENT views, as the CLIENT, against the same formula.
    const clientRows = await asUser(world.clientId, (c) =>
      c.query<{ n: string; total: string }>(
        `select count(*) filter (where v.paid_minor <> app.period_allocated(v.id)
                                   or v.outstanding_minor <> greatest(v.amount_due_minor - app.period_allocated(v.id), 0)
                                   or v.status <> app.billing_status(v.amount_due_minor, app.period_allocated(v.id), (select voided_at from public.billing_periods where id = v.id)))::text as n,
                count(*)::text as total
           from public.client_billing_periods v`,
      ),
    );
    expect(clientRows.rows[0]!.n).toBe('0');
    expect(Number(clientRows.rows[0]!.total)).toBeGreaterThan(5);

    const summary = await asUser(world.clientId, (c) =>
      c.query<{ month_key: string; generated: string; paid: string; outstanding: string; overpaid: string }>(
        `select s.month_key::text, s.generated_minor::text as generated, s.paid_minor::text as paid, s.outstanding_minor::text as outstanding, s.overpaid_minor::text as overpaid
           from public.client_monthly_summary s order by s.month_key`,
      ),
    );
    // The reference reads the base table the CLIENT cannot: service role with the CLIENT's identity,
    // so `can_read_agreement` / `period_visible_to_client` answer for them.
    const reference = await asServiceAs(world.clientId, (c) =>
      c.query<{ month_key: string; generated: string; paid: string; outstanding: string; overpaid: string }>(
        `select bp.month_key::text, sum(bp.amount_due_minor)::text as generated,
                sum(least(app.period_allocated(bp.id), bp.amount_due_minor))::text as paid,
                sum(greatest(bp.amount_due_minor - app.period_allocated(bp.id), 0))::text as outstanding,
                sum(greatest(app.period_allocated(bp.id) - bp.amount_due_minor, 0))::text as overpaid
           from public.billing_periods bp
          where app.can_read_agreement(bp.agreement_id) and app.period_visible_to_client(bp.id)
          group by bp.month_key order by bp.month_key`,
      ),
    );
    expect(summary.rows).toEqual(reference.rows);
    expect(summary.rows.length).toBeGreaterThan(1);
  });
});
