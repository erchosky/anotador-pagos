import { describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';
import type { Session } from '../../src/shared/auth/types';

/**
 * `/informes/cierre` for a closed month shows the photograph taken at the
 * close, never the live tables dressed up as it. A late payment for a week of
 * that month is allowed and changes the live figures; the page keeps the
 * snapshot and lists what moved, apart and labelled.
 */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

const { getClosureView, summaryDrift } = await import('../../src/modules/closures/queries');

function ownerSession(world: World): Session {
  return { userId: world.ownerId, username: 'owner', displayName: 'Owner', role: 'OWNER', workspaceId: world.workspaceId, timezone: 'Europe/Madrid', unreadCount: 0, mode: 'NORMAL' };
}

describe('closed month: the page shows the snapshot', () => {
  it('open month → live; closed month → snapshot; a late payment → snapshot unchanged, drift listed', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');
    const periods = await listPeriods(world);
    await asUser(world.ownerId, (c) =>
      c.query('select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, $5::jsonb, null)', [
        world.agreementId, '2026-06-08T10:00:00Z', world.methods.paypal, world.accounts.paypal,
        JSON.stringify([{ billing_period_id: periods[0]!.billing_period_id, amount_minor: 7500 }]),
      ]),
    );

    const open = await getClosureView(ownerSession(world), '2026-06');
    expect(open.summarySource).toBe('live');
    expect(open.drift).toBeNull();
    expect(open.summary.collected_minor).toBe(7500);

    await asUser(world.ownerId, (c) => c.query('select public.close_month($1, $2::date, null)', [world.workspaceId, '2026-06-01']));

    const closed = await getClosureView(ownerSession(world), '2026-06');
    expect(closed.summarySource).toBe('snapshot');
    expect(closed.closure?.status).toBe('CLOSED');
    expect(closed.summary.collected_minor).toBe(7500);
    expect(closed.drift).toBeNull();
    expect(closed.summary).toEqual(closed.live);

    // A July payment for the second June week: allowed, and it moves the live figures.
    await asUser(world.ownerId, (c) =>
      c.query('select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, $5::jsonb, null)', [
        world.agreementId, '2026-07-10T10:00:00Z', world.methods.paypal, world.accounts.paypal,
        JSON.stringify([{ billing_period_id: periods[1]!.billing_period_id, amount_minor: 7500 }]),
      ]),
    );

    const after = await getClosureView(ownerSession(world), '2026-06');
    expect(after.summarySource).toBe('snapshot');
    expect(after.summary.collected_minor).toBe(7500); // the photograph
    expect(after.live.collected_minor).toBe(15000); // the tables today
    expect(after.summary.periods.find((p) => p.id === periods[1]!.billing_period_id)?.allocated_minor).toBe(0);
    expect(after.drift).toEqual(
      expect.arrayContaining([
        { key: 'collected_minor', snapshot: 7500, live: 15000 },
        { key: 'outstanding_minor', snapshot: 30000 - 7500, live: 30000 - 15000 },
      ]),
    );

    // The stored row still says what it said at the close.
    const stored = await asService((c) => c.query<{ collected_minor: string }>('select collected_minor from public.monthly_closures where month = $1::date', ['2026-06-01']));
    expect(Number(stored.rows[0]!.collected_minor)).toBe(7500);

    // Reopened: back to live, no drift.
    await asUser(world.ownerId, (c) => c.query('select public.reopen_month($1, $2::date, $3)', [world.workspaceId, '2026-06-01', 'corrección']));
    const reopened = await getClosureView(ownerSession(world), '2026-06');
    expect(reopened.summarySource).toBe('live');
    expect(reopened.summary.collected_minor).toBe(15000);
    expect(reopened.drift).toBeNull();
  });

  it('summaryDrift compares the headline figures only, tolerating a snapshot from before a field existed', () => {
    const base = { generated_minor: 100, collected_minor: 50, outstanding_minor: 50, overpaid_minor: 0, cash_received_minor: 50, income_minor: 50, expenses_minor: 0, net_minor: 50 };
    expect(summaryDrift(base as never, base as never)).toEqual([]);
    const older = { ...base } as Record<string, number>;
    delete older['overpaid_minor'];
    expect(summaryDrift(older as never, { ...base, overpaid_minor: 0 } as never)).toEqual([]);
    expect(summaryDrift(base as never, { ...base, net_minor: 40 } as never)).toEqual([{ key: 'net_minor', snapshot: 50, live: 40 }]);
  });
});
