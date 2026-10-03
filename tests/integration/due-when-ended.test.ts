import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asServiceAs, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';
import { addDays } from '../../src/shared/dates/dates';

/**
 * Payment is due the day after an installment ends (0044): the installment in
 * progress is not a debt yet, and the money received before the app covers
 * the installments of that time through `settle_history`, and only through it.
 */
async function coverage(world: World, userId = world.ownerId) {
  return asUser(userId, async (client) => {
    const { rows } = await client.query<{ r: Record<string, any> }>('select public.coverage_summary($1) as r', [world.agreementId]);
    return rows[0]!.r;
  });
}

const today = () => new Date().toISOString().slice(0, 10);
const thisMonthStart = () => `${today().slice(0, 7)}-01`;

describe('an installment is owed once it has ended', () => {
  let world: World;

  beforeEach(async () => {
    // The current month: its four installments, some ended, one in progress, the rest future.
    world = await setupWorld({ startsOn: thisMonthStart() });
    await ensurePeriods(world, today());
  });

  it('counts only the ended installments as owed; the current one has a due date, not a debt', async () => {
    const periods = await listPeriods(world);
    expect(periods).toHaveLength(4);
    const ended = periods.filter((p) => p.ends_on < today());
    const current = periods.find((p) => p.starts_on <= today() && today() <= p.ends_on)!;
    const c = await coverage(world);
    expect(c.weeks).toBe(4);
    expect(c.weeks_due).toBe(ended.length);
    expect(c.outstanding_minor).toBe(ended.length * 7500);
    expect(c.upcoming_minor).toBe((4 - ended.length) * 7500);
    if (ended.length > 0) {
      expect(c.next_pending.id).toBe(ended[0]!.billing_period_id);
      expect(c.next_pending.due_on).toBe(addDays(ended[0]!.ends_on, 1));
    } else {
      expect(c.next_pending).toBeNull();
    }
    expect(c.current_week.id).toBe(current.billing_period_id);
    expect(c.current_week.due_on).toBe(addDays(current.ends_on, 1));
    expect(c.paid_through).toBeNull();
    expect(c.current_month).toMatchObject({ due_minor: 30000, paid_minor: 0, outstanding_minor: 30000, installments: 4 });
  });

  it('is "al día" with the current installment unpaid once the ended ones are covered', async () => {
    const periods = await listPeriods(world);
    const ended = periods.filter((p) => p.ends_on < today());
    if (ended.length > 0) {
      await asUser(world.ownerId, (client) =>
        client.query('select public.record_payment($1, $2::bigint, now(), $3, $4, null, null, $5::jsonb, null)', [
          world.agreementId,
          ended.length * 7500,
          world.methods.paypal,
          world.accounts.paypal,
          JSON.stringify(ended.map((p) => ({ billing_period_id: p.billing_period_id, amount_minor: 7500 }))),
        ]),
      );
    }
    const c = await coverage(world);
    expect(c.weeks_due).toBe(0);
    expect(c.outstanding_minor).toBe(0);
    expect(c.next_pending).toBeNull();
    expect(c.paid_through).toBe(ended.length > 0 ? ended[ended.length - 1]!.ends_on : null);
    expect(c.current_week.outstanding_minor).toBe(7500);
    expect(c.upcoming_minor).toBe((4 - ended.length) * 7500);
    expect(c.current_month).toMatchObject({ due_minor: 30000, paid_minor: ended.length * 7500, outstanding_minor: (4 - ended.length) * 7500 });
  });
});

describe('settling the weeks before the app with the historical money', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-07-01' });
    await ensurePeriods(world, '2026-09-14');
    await asUser(world.ownerId, async (client) => {
      const imp = (ref: string, amount: number, method: string, account: string, at: string, total: boolean) =>
        client.query('select public.import_historical_payment($1, $2::bigint, $3::timestamptz, $4, $5, $6, null, $7, $8)', [
          world.agreementId, amount, at, method, account, ref, 'MONTH', total,
        ]);
      await imp('HIST-2026-07-PAYPAL', 15000, world.methods.paypal, world.accounts.paypal, '2026-07-31T10:00:00Z', true);
      await imp('HIST-2026-07-CASH', 15000, world.methods.cash, world.accounts.cash, '2026-07-31T10:00:00Z', true);
      await imp('HIST-2026-08-PAYPAL-75', 7500, world.methods.paypal, world.accounts.paypal, '2026-08-31T10:00:00Z', false);
      await imp('HIST-2026-08-CASH-75', 7500, world.methods.cash, world.accounts.cash, '2026-08-31T10:00:00Z', false);
      await imp('HIST-2026-08-CASH-100', 10000, world.methods.cash, world.accounts.cash, '2026-08-31T10:00:00Z', false);
      await imp('HIST-2026-08-PAYPAL-50', 5000, world.methods.paypal, world.accounts.paypal, '2026-08-31T10:00:00Z', false);
    });
  });

  it('starts with July and gives every month its four installments (0054)', async () => {
    const periods = await listPeriods(world);
    expect(periods[0]!.starts_on).toBe('2026-07-01');
    expect(periods).toHaveLength(12);
    expect(periods.map((p) => p.starts_on)).toContain('2026-08-22');
    expect(periods.map((p) => p.starts_on)).toContain('2026-09-08');
    expect(periods.map((p) => p.starts_on)).not.toContain('2026-08-31');
  });

  it('covers exactly the weeks up to the date given, oldest first, and is idempotent', async () => {
    const result = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ r: Record<string, any> }>("select public.settle_history($1, '2026-08-31') as r", [world.agreementId]);
      return rows[0]!.r;
    });
    expect(result.applied_minor).toBe(60000);
    expect(result.weeks_uncovered).toBe(0);
    expect(result.history_left_minor).toBe(0);

    const periods = await listPeriods(world);
    const covered = periods.filter((p) => p.ends_on <= '2026-08-31');
    expect(covered).toHaveLength(8);
    expect(covered.every((p) => p.status === 'PAID')).toBe(true);
    expect(periods.filter((p) => p.ends_on > '2026-08-31').every((p) => p.status === 'PENDING')).toBe(true);

    const c = await coverage(world);
    expect(c.paid_through).toBe('2026-08-31');
    expect(c.credit_minor).toBe(0);

    // A second call has nothing left to apply and writes no audit line.
    const again = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ r: Record<string, any> }>("select public.settle_history($1, '2026-08-31') as r", [world.agreementId]);
      return rows[0]!.r;
    });
    expect(again.applied_minor).toBe(0);
    const audit = await asService((client) => client.query(`select id from public.audit_events where event_type = 'history.settled'`));
    expect(audit.rows).toHaveLength(1);
  });

  it('never applies history beyond the date given, and refuses every other allocation path', async () => {
    // Through 31 July: the four installments of July.
    await asUser(world.ownerId, (client) => client.query("select public.settle_history($1, '2026-07-31')", [world.agreementId]));
    const periods = await listPeriods(world);
    expect(periods.filter((p) => p.ends_on <= '2026-07-31' && p.status === 'PAID')).toHaveLength(4);
    expect(periods.filter((p) => p.ends_on > '2026-07-31').every((p) => p.status === 'PENDING')).toBe(true);

    const payment = await asService((client) => client.query<{ id: string }>(`select id from public.payments where reference = 'HIST-2026-08-CASH-100'`));
    await expect(
      asUser(world.ownerId, (client) =>
        client.query('select public.reallocate_payment($1, $2::jsonb, null)', [payment.rows[0]!.id, JSON.stringify([{ billing_period_id: periods[9]!.billing_period_id, amount_minor: 7500 }])]),
      ),
    ).rejects.toThrow(/historical_payment_allocation/);
    // The OWNER's session cannot insert allocations at all; a privileged path still meets the trigger.
    await expect(
      asUser(world.ownerId, (client) =>
        client.query('insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor) values ($1, $2, $3, 7500)', [
          world.workspaceId, payment.rows[0]!.id, periods[9]!.billing_period_id,
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asServiceAs(world.ownerId, (client) =>
        client.query('insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor) values ($1, $2, $3, 7500)', [
          world.workspaceId, payment.rows[0]!.id, periods[9]!.billing_period_id,
        ]),
      ),
    ).rejects.toThrow(/historical_payment_allocation/);
  });

  it('is the OWNER\'s to call', async () => {
    await expect(asUser(world.clientId, (client) => client.query("select public.settle_history($1, '2026-08-31')", [world.agreementId]))).rejects.toThrow(/forbidden/);
  });
});
