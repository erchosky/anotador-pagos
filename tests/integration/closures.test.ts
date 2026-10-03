import { beforeEach, describe, expect, it } from 'vitest';
import { asUser } from '../helpers/db';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';

async function summary(world: World, month: string) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ result: Record<string, number> }>(
      'select public.month_summary($1, $2::date) as result',
      [world.workspaceId, month],
    );
    return rows[0]!.result;
  });
}

async function closeMonth(world: World, month: string, key: string | null = null) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ result: { closure_id: string } }>(
      'select public.close_month($1, $2::date, $3) as result',
      [world.workspaceId, month, key],
    );
    return rows[0]!.result;
  });
}

describe('monthly closure', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');

    await asUser(world.ownerId, async (client) => {
      await client.query(
        'select public.record_payment($1, 15000, $2::timestamptz, $3, $4, null, null, null, null)',
        [world.agreementId, '2026-06-15T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );
      await client.query(
        'select public.record_income($1, $2, $3, 18436::bigint, 0::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-06-14', 'Twitch'],
      );
      await client.query(
        'select public.record_expense($1, $2, $3, 2000::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.categories.food, '2026-06-20', 'Compra'],
      );
    });
  });

  it('separates generated, collected and cash received (BR-90)', async () => {
    const june = await summary(world, '2026-06-01');

    expect(Number(june.generated_minor)).toBe(30000); // June owes its rate: four installments (0054)
    expect(Number(june.collected_minor)).toBe(15000);
    expect(Number(june.outstanding_minor)).toBe(15000);
    expect(Number(june.cash_received_minor)).toBe(15000);
    expect(Number(june.income_minor)).toBe(33436); // client payment + Twitch
    expect(Number(june.expenses_minor)).toBe(2000);
    expect(Number(june.net_minor)).toBe(31436);
  });

  it('refuses a movement dated inside a closed month, and allows it again after reopening (BR-95)', async () => {
    await closeMonth(world, '2026-06-01');

    const before = await asUser(world.ownerId, (client) =>
      client.query<{ generated_minor: string; net_minor: string }>(
        'select generated_minor, net_minor from public.monthly_closures where month = $1::date',
        ['2026-06-01'],
      ),
    );

    const lateExpense = () =>
      asUser(world.ownerId, (client) =>
        client.query('select public.record_expense($1, $2, $3, 5000::bigint, $4::date, $5, null, null, null)', [
          world.workspaceId,
          world.accounts.paypal,
          world.categories.tech,
          '2026-06-25',
          'Compra tardía',
        ]),
      );

    // A closed month is closed: nothing lands in it silently.
    await expect(lateExpense()).rejects.toThrow(/month_closed/);
    expect(Number((await summary(world, '2026-06-01')).expenses_minor)).toBe(2000);

    // Reopening is the explicit, audited way back.
    await asUser(world.ownerId, (client) =>
      client.query('select public.reopen_month($1, $2::date, $3)', [world.workspaceId, '2026-06-01', 'Factura olvidada']),
    );
    await lateExpense();

    const after = await asUser(world.ownerId, (client) =>
      client.query<{ generated_minor: string; net_minor: string }>(
        'select generated_minor, net_minor from public.monthly_closures where month = $1::date',
        ['2026-06-01'],
      ),
    );
    // The snapshot taken at close time never moves; the live summary does.
    expect(after.rows[0]).toEqual(before.rows[0]);
    expect(Number((await summary(world, '2026-06-01')).expenses_minor)).toBe(7000);
  });

  it('refuses to close the same month twice', async () => {
    await closeMonth(world, '2026-06-01');
    await expect(closeMonth(world, '2026-06-01')).rejects.toThrow(/already_closed/);
  });

  it('is idempotent under a double tap', async () => {
    const first = await closeMonth(world, '2026-06-01', 'close-key-000001');
    const second = await closeMonth(world, '2026-06-01', 'close-key-000001');
    expect(second.closure_id).toBe(first.closure_id);
  });

  it('reopens with an audited reason and keeps the closure record', async () => {
    const closure = await closeMonth(world, '2026-06-01');

    await asUser(world.ownerId, (client) =>
      client.query('select public.reopen_month($1, $2::date, $3)', [
        world.workspaceId,
        '2026-06-01',
        'Faltaba un gasto',
      ]),
    );

    const stored = await asUser(world.ownerId, (client) =>
      client.query<{ status: string }>('select status::text as status from public.monthly_closures where id = $1', [
        closure.closure_id,
      ]),
    );
    expect(stored.rows[0]!.status).toBe('REOPENED');

    const events = await asUser(world.ownerId, (client) =>
      client.query<{ event: string; reason: string | null }>(
        'select event::text as event, reason from public.monthly_closure_events order by created_at',
      ),
    );
    expect(events.rows.map((row) => row.event)).toEqual(['CLOSED', 'REOPENED']);
    expect(events.rows[1]!.reason).toBe('Faltaba un gasto');

    // And it can be closed again afterwards.
    await expect(closeMonth(world, '2026-06-01')).resolves.toMatchObject({ closure_id: closure.closure_id });
  });

  it('is refused to the CLIENT', async () => {
    // Each denial runs in its own transaction: a failed statement aborts the
    // one it was issued in.
    await expect(
      asUser(world.clientId, (client) =>
        client.query('select public.close_month($1, $2::date, null)', [world.workspaceId, '2026-06-01']),
      ),
    ).rejects.toThrow(/forbidden/);

    await expect(
      asUser(world.clientId, (client) =>
        client.query('select public.reopen_month($1, $2::date, null)', [world.workspaceId, '2026-06-01']),
      ),
    ).rejects.toThrow(/forbidden/);
  });
});
