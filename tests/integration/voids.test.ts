import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * Voiding a week and voiding a movement.
 *
 * Both were reachable from the database and from nowhere else until v3 put
 * them on a screen, so what the screens promise is asserted here: the refusals
 * that make the buttons safe to offer, and the unwinding that makes them worth
 * offering at all.
 */
describe('voiding a week', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');
  });

  async function firstPeriod(): Promise<{ id: string; amount_due_minor: number }> {
    return asService(async (client) => {
      const { rows } = await client.query<{ id: string; amount_due_minor: number }>(
        'select id, amount_due_minor from public.billing_periods order by starts_on limit 1',
      );
      return rows[0]!;
    });
  }

  it('marks the week VOID and stops counting it as debt (BR-31)', async () => {
    const period = await firstPeriod();

    await asUser(world.ownerId, (client) =>
      client.query('select public.void_billing_period($1, $2)', [period.id, 'Semana facturada por error']),
    );

    const row = await asService(async (client) => {
      const { rows } = await client.query<{ status: string; void_reason: string; voided_at: string | null }>(
        'select status::text as status, void_reason, voided_at from public.billing_periods where id = $1',
        [period.id],
      );
      return rows[0]!;
    });

    expect(row.status).toBe('VOID');
    expect(row.void_reason).toBe('Semana facturada por error');
    expect(row.voided_at).not.toBeNull();
  });

  it('refuses while a payment is still allocated to it', async () => {
    const period = await firstPeriod();

    await asUser(world.ownerId, (client) =>
      client.query('select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, null)', [
        world.agreementId,
        '2026-06-05T10:00:00Z',
        world.methods.paypal,
        world.accounts.paypal,
      ]),
    );

    await expect(
      asUser(world.ownerId, (client) =>
        client.query('select public.void_billing_period($1, null)', [period.id]),
      ),
    ).rejects.toThrow(/pagos asignados/);
  });

  it('is refused to the CLIENT', async () => {
    const period = await firstPeriod();

    await expect(
      asUser(world.clientId, (client) =>
        client.query('select public.void_billing_period($1, null)', [period.id]),
      ),
    ).rejects.toThrow();
  });
});

describe('voiding a movement', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');
  });

  async function balance(accountId: string): Promise<number> {
    return asService(async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        'select balance_minor from public.account_balances where account_id = $1',
        [accountId],
      );
      return Number(rows[0]?.balance_minor ?? 0);
    });
  }

  it('takes the money back out of the account it put in', async () => {
    const transactionId = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { transaction_id: string } }>(
        'select public.record_income($1, $2, $3, 18436::bigint, 0::bigint, $4::date, $5, null, null, null) as result',
        [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-06-14', 'Twitch'],
      );
      return rows[0]!.result.transaction_id;
    });

    expect(await balance(world.accounts.paypal)).toBe(18436);

    await asUser(world.ownerId, (client) =>
      client.query('select public.void_finance_transaction($1, $2)', [transactionId, 'Duplicado']),
    );

    expect(await balance(world.accounts.paypal)).toBe(0);

    const status = await asService(async (client) => {
      const { rows } = await client.query<{ status: string }>(
        'select status::text as status from public.finance_transactions where id = $1',
        [transactionId],
      );
      return rows[0]!.status;
    });
    expect(status).toBe('VOIDED');
  });

  it('refuses twice, and refuses a movement that belongs to a payment', async () => {
    const incomeId = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { transaction_id: string } }>(
        'select public.record_income($1, $2, $3, 5000::bigint, 0::bigint, $4::date, $5, null, null, null) as result',
        [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-06-14', 'Twitch'],
      );
      return rows[0]!.result.transaction_id;
    });

    await asUser(world.ownerId, (client) =>
      client.query('select public.void_finance_transaction($1, null)', [incomeId]),
    );
    await expect(
      asUser(world.ownerId, (client) =>
        client.query('select public.void_finance_transaction($1, null)', [incomeId]),
      ),
    ).rejects.toThrow(/ya está anulado/);

    // A payment records its own income; that one is undone by voiding the
    // payment, which also unwinds the allocations.
    await asUser(world.ownerId, (client) =>
      client.query('select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, null)', [
        world.agreementId,
        '2026-06-05T10:00:00Z',
        world.methods.paypal,
        world.accounts.paypal,
      ]),
    );

    const paymentTransaction = await asService(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        'select id from public.finance_transactions where payment_id is not null limit 1',
      );
      return rows[0]!.id;
    });

    await expect(
      asUser(world.ownerId, (client) =>
        client.query('select public.void_finance_transaction($1, null)', [paymentTransaction]),
      ),
    ).rejects.toThrow(/pertenece a un pago/);
  });

  it('refuses when the money has already been spent', async () => {
    const incomeId = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { transaction_id: string } }>(
        'select public.record_income($1, $2, $3, 10000::bigint, 0::bigint, $4::date, $5, null, null, null) as result',
        [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-06-10', 'Twitch'],
      );
      return rows[0]!.result.transaction_id;
    });

    await asUser(world.ownerId, (client) =>
      client.query('select public.record_expense($1, $2, $3, 9000::bigint, $4::date, $5, null, null, null)', [
        world.workspaceId,
        world.accounts.paypal,
        world.categories.food,
        '2026-06-20',
        'Compra',
      ]),
    );

    await expect(
      asUser(world.ownerId, (client) =>
        client.query('select public.void_finance_transaction($1, null)', [incomeId]),
      ),
    ).rejects.toThrow();
  });
});
