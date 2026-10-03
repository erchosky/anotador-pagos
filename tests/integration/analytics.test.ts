import { beforeAll, describe, expect, it } from 'vitest';
import { asUser } from '../helpers/db';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';

describe('analytics', () => {
  let world: World;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-07-31');

    await asUser(world.ownerId, async (client) => {
      // First week paid the day it ended: on time.
      await client.query(
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, null)',
        [world.agreementId, '2026-06-07T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );
      // Second week paid a month later: late.
      await client.query(
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, null)',
        [world.agreementId, '2026-07-20T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );
      await client.query(
        'select public.record_income($1, $2, $3, 20000::bigint, 1000::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-06-14', 'Twitch'],
      );
      await client.query(
        'select public.record_expense($1, $2, $3, 3000::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.categories.food, '2026-06-20', 'Compra'],
      );
      await client.query(
        'select public.record_expense($1, $2, $3, 4500::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.categories.tech, '2026-07-05', 'Teclado'],
      );
    });
  });

  it('returns one row per month with both lenses side by side', async () => {
    const series = await asUser(world.ownerId, (client) =>
      client.query<{ month: string; generated_minor: string; income_minor: string; expenses_minor: string }>(
        `select month::text as month, generated_minor, income_minor, expenses_minor
         from public.monthly_series($1, '2026-06-01'::date, '2026-07-31'::date)`,
        [world.workspaceId],
      ),
    );

    expect(series.rows).toHaveLength(2);
    expect(series.rows[0]).toMatchObject({ month: '2026-06-01', generated_minor: '30000' }); // the month owes its rate: four installments (0054)
    // Twitch net (19000) plus the client payment mirror (7500).
    expect(Number(series.rows[0]!.income_minor)).toBe(26500);
    expect(Number(series.rows[1]!.expenses_minor)).toBe(4500);
  });

  it('breaks expenses down by category, biggest first', async () => {
    const rows = await asUser(world.ownerId, (client) =>
      client.query<{ name: string; amount_minor: string }>(
        `select name, amount_minor from public.expenses_by_category($1, '2026-06-01'::date, '2026-07-31'::date)`,
        [world.workspaceId],
      ),
    );

    expect(rows.rows.map((row) => [row.name, Number(row.amount_minor)])).toEqual([
      ['Tecnología', 4500],
      ['Alimentación', 3000],
    ]);
  });

  it('breaks income down by source', async () => {
    const rows = await asUser(world.ownerId, (client) =>
      client.query<{ name: string; amount_minor: string }>(
        `select name, amount_minor from public.income_by_source($1, '2026-06-01'::date, '2026-07-31'::date)`,
        [world.workspaceId],
      ),
    );

    const byName = Object.fromEntries(rows.rows.map((row) => [row.name, Number(row.amount_minor)]));
    expect(byName['Twitch']).toBe(19000);
    expect(byName['Trabajo del acuerdo']).toBe(15000);
  });

  it('measures agreement health from real payment dates only (§267)', async () => {
    const health = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: Record<string, number | string | null> }>(
        'select public.agreement_health($1) as result',
        [world.workspaceId],
      );
      return rows[0]!.result;
    });

    expect(health['weeks_paid']).toBe(2);
    expect(health['weeks_on_time']).toBe(1); // the first one, same day it ended
    expect(Number(health['longest_delay_days'])).toBeGreaterThan(7);
    expect(Number(health['outstanding_minor'])).toBeGreaterThan(0);
    expect(health['oldest_outstanding_on']).toBe('2026-06-21');
  });

  it('is refused to the CLIENT', async () => {
    await expect(
      asUser(world.clientId, (client) =>
        client.query(`select * from public.monthly_series($1, '2026-06-01'::date, '2026-07-31'::date)`, [
          world.workspaceId,
        ]),
      ),
    ).rejects.toThrow(/forbidden/);

    await expect(
      asUser(world.clientId, (client) =>
        client.query('select public.agreement_health($1)', [world.workspaceId]),
      ),
    ).rejects.toThrow(/forbidden/);

    await expect(
      asUser(world.clientId, (client) =>
        client.query(`select * from public.expenses_by_category($1, '2026-06-01'::date, '2026-07-31'::date)`, [
          world.workspaceId,
        ]),
      ),
    ).rejects.toThrow(/forbidden/);
  });
});
