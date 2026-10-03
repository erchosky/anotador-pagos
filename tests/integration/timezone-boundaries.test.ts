import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Every calendar concept — week, due date, month, paid-through — is decided
 * in the agreement's timezone (Europe/Madrid), never in the server's (Phase
 * 24). The database session below runs deliberately in a far-away timezone
 * so a function that leaned on the default would show it.
 */

async function inTimezone<T>(userId: string, timezone: string, sql: string, values: unknown[]): Promise<T> {
  return asUser(userId, async (client) => {
    await client.query(`set local timezone to '${timezone}'`);
    const { rows } = await client.query<{ r: T }>(sql, values);
    return rows[0]!.r;
  });
}

describe('calendar boundaries in Europe/Madrid', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-03-01' });
  });

  it.each(['Pacific/Kiritimati', 'America/Los_Angeles', 'UTC'])('generates the same installments across both DST changes with the session in %s', async (tz) => {
    await inTimezone(world.ownerId, tz, 'select public.ensure_billing_periods($1, $2::date) as r', [world.workspaceId, '2026-11-08']);
    const periods = await listPeriods(world);
    const around = periods.filter((p) => ['2026-03-22', '2026-04-01', '2026-10-22', '2026-11-01'].includes(p.starts_on as string));
    expect(around.map((p) => `${p.starts_on}..${p.ends_on}`)).toEqual([
      '2026-03-22..2026-03-31', // CET → CEST on Sunday 29 March, inside the fourth installment
      '2026-04-01..2026-04-07',
      '2026-10-22..2026-10-31', // CEST → CET on Sunday 25 October, inside the fourth installment
      '2026-11-01..2026-11-07',
    ]);
    expect(periods.find((p) => p.starts_on === '2026-10-22')!.month_key).toBe('2026-10-01');
    // Nine months (March–November), four installments each; none twice, none skipped.
    const starts = periods.map((p) => p.starts_on as string);
    expect(starts).toHaveLength(36);
    expect(new Set(starts).size).toBe(starts.length);
  });

  it('a rate change effective on 1 April applies to April and not to the installment that spans the DST change', async () => {
    await asUser(world.ownerId, (c) => c.query('select public.set_agreement_rate($1, 36000::bigint, $2::date, $3::date)', [world.agreementId, '2026-04-01', '2026-03-25']));
    await inTimezone(world.ownerId, 'Pacific/Kiritimati', 'select public.ensure_billing_periods($1, $2::date) as r', [world.workspaceId, '2026-04-12']);
    const periods = await listPeriods(world);
    const before = periods.find((p) => p.starts_on === '2026-03-22')!;
    const after = periods.find((p) => p.starts_on === '2026-04-01')!;
    expect(Number(before.amount_due_minor)).toBe(7500);
    expect(Number(after.amount_due_minor)).toBe(9000);
  });

  it('a pause across the autumn change skips exactly the installments it touches', async () => {
    await asUser(world.ownerId, (c) => c.query('select public.pause_agreement($1, $2::date, $3::date, $4)', [world.agreementId, '2026-10-24', '2026-11-02', 'puente']));
    await inTimezone(world.ownerId, 'America/Los_Angeles', 'select public.ensure_billing_periods($1, $2::date) as r', [world.workspaceId, '2026-11-15']);
    const starts = (await listPeriods(world)).map((p) => p.starts_on as string);
    expect(starts).not.toContain('2026-10-22');
    expect(starts).not.toContain('2026-11-01');
    expect(starts).toContain('2026-10-15');
    expect(starts).toContain('2026-11-08');
  });

  it('the last day of a month at 23:30 in Madrid is still that month; 00:30 the next day is the next month, whatever the session timezone', async () => {
    await ensurePeriods(world, '2026-04-12');
    for (const tz of ['Pacific/Kiritimati', 'America/Los_Angeles']) {
      const summary = async (month: string) =>
        inTimezone<{ gross_received_minor: number }>(world.ownerId, tz, 'select public.month_summary($1, $2::date) as r', [world.workspaceId, month]);
      const marchBefore = (await summary('2026-03-01')).gross_received_minor;
      // 31 March, 23:30 CEST = 21:30 UTC → March. 1 April, 00:30 CEST = 22:30 UTC on 31 March → April.
      await inTimezone(world.ownerId, tz, 'select public.record_payment($1, 1000::bigint, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r', [
        world.agreementId,
        '2026-03-31T21:30:00Z',
        world.methods.paypal,
        world.accounts.paypal,
        '[]',
      ]);
      await inTimezone(world.ownerId, tz, 'select public.record_payment($1, 2000::bigint, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r', [
        world.agreementId,
        '2026-03-31T22:30:00Z',
        world.methods.paypal,
        world.accounts.paypal,
        '[]',
      ]);
      expect((await summary('2026-03-01')).gross_received_minor - marchBefore).toBe(1000);
    }
    const april = await inTimezone<{ gross_received_minor: number }>(world.ownerId, 'UTC', 'select public.month_summary($1, $2::date) as r', [world.workspaceId, '2026-04-01']);
    expect(april.gross_received_minor).toBe(4000);
  });

  it('the due date and «in progress» of the current week are judged on the Madrid date', async () => {
    // The agreement starts on 1 March 2026; ask the calendar from two far-away session timezones.
    await ensurePeriods(world, '2026-03-15');
    const sunday = await inTimezone<{ current_week: { starts_on: string; due_on: string } | null; weeks_due: number }>(
      world.ownerId,
      'Pacific/Kiritimati',
      `select public.coverage_summary($1) as r`,
      [world.agreementId],
    );
    // Whatever the real date, the answer is computed from the workspace's own
    // `now() at time zone`, so the two session timezones agree exactly.
    const again = await inTimezone<typeof sunday>(world.ownerId, 'America/Los_Angeles', `select public.coverage_summary($1) as r`, [world.agreementId]);
    expect(again).toEqual(sunday);
    const workspace = await asService((c) => c.query<{ timezone: string }>('select timezone from public.workspaces where id = $1', [world.workspaceId]));
    expect(workspace.rows[0]!.timezone).toBe('Europe/Madrid');
  });
});
