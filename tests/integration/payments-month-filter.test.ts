import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { asUser } from '../helpers/db';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';
import type { Session } from '../../src/shared/auth/types';

/**
 * `/pagos?mes=YYYY-MM` used to compare `to_char(paid_at at time zone tz)`
 * per row; it now compares `paid_at` with the month's bounds as instants, so
 * the index applies. The two must agree for every month, including the
 * boundary instants around midnight in Europe/Madrid on both sides of a DST
 * change — a payment at 23:30 UTC on the last day of March is April in
 * Madrid, and one at 22:30 UTC on 31 October is still October.
 */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

const { listPayments } = await import('../../src/modules/payments/queries');

function ownerSession(world: World): Session {
  return { userId: world.ownerId, username: 'owner', displayName: 'Owner', role: 'OWNER', workspaceId: world.workspaceId, timezone: 'Europe/Madrid', unreadCount: 0, mode: 'NORMAL' };
}

describe('the month filter of the payments list', () => {
  it('returns exactly the rows the to_char formulation returns, around every boundary', async () => {
    const world = await setupWorld({ startsOn: '2026-01-05' });
    await ensurePeriods(world, '2026-12-27');
    const instants = [
      '2026-03-31T21:59:59Z', '2026-03-31T22:00:00Z', // 23:59 / 00:00 Madrid (CEST) → March / April
      '2026-10-31T22:59:59Z', '2026-10-31T23:00:00Z', // 23:59 / 00:00 Madrid (CET) → October / November
      '2026-06-30T21:59:59Z', '2026-06-30T22:00:00Z',
      '2026-12-31T22:59:59Z', '2026-12-31T23:00:00Z', // year boundary
      '2026-01-01T00:00:00Z', '2026-02-28T23:30:00Z',
    ];
    for (const at of instants) {
      await asUser(world.ownerId, (c) =>
        c.query('select public.record_payment($1, 100::bigint, $2::timestamptz, $3, $4, $5, null, null, $6)', [world.agreementId, at, world.methods.paypal, world.accounts.paypal, at, randomUUID()]),
      );
    }

    for (const month of ['2026-01', '2026-02', '2026-03', '2026-04', '2026-06', '2026-07', '2026-10', '2026-11', '2026-12', '2027-01']) {
      const expected = await asUser(world.ownerId, (c) =>
        c.query<{ reference: string }>(`select reference from public.payments where workspace_id = $1 and to_char(paid_at at time zone 'Europe/Madrid', 'YYYY-MM') = $2 order by paid_at desc`, [world.workspaceId, month]),
      );
      const page = await listPayments(ownerSession(world), { month });
      expect(page.payments.map((p) => p.reference)).toEqual(expected.rows.map((r) => r.reference));
      expect(page.total).toBe(expected.rows.length);
    }
  });
});
