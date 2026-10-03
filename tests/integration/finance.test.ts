import { beforeEach, describe, expect, it } from 'vitest';
import { asUser } from '../helpers/db';
import { accountBalance, setupWorld, type World } from '../helpers/world';

async function recordIncome(
  world: World,
  options: { account: string; source: string; gross: number; fee?: number; on?: string },
) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ record_income: { transaction_id: string; net_amount_minor: number } }>(
      `select public.record_income($1, $2, $3, $4::bigint, $5::bigint, $6::date, $7, $8, $9, $10) as record_income`,
      [
        world.workspaceId,
        options.account,
        options.source,
        options.gross,
        options.fee ?? 0,
        options.on ?? '2026-06-10',
        'Ingreso',
        null,
        null,
        null,
      ],
    );
    return rows[0]!.record_income;
  });
}

async function recordExpense(
  world: World,
  options: {
    account: string;
    category: string;
    amount: number;
    on?: string;
    funding?: Array<{ source_id: string; amount_minor: number }> | null;
  },
) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ record_expense: { transaction_id: string; funding: unknown[] } }>(
      `select public.record_expense($1, $2, $3, $4::bigint, $5::date, $6, $7, $8::jsonb, $9) as record_expense`,
      [
        world.workspaceId,
        options.account,
        options.category,
        options.amount,
        options.on ?? '2026-06-20',
        'Gasto',
        null,
        options.funding ? JSON.stringify(options.funding) : null,
        null,
      ],
    );
    return rows[0]!.record_expense;
  });
}

async function breakdown(world: World, transactionId: string) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ source_id: string; amount_minor: string }>(
      `select source_id, amount_minor from public.expense_funding_breakdown
       where transaction_id = $1
       order by amount_minor desc, source_id`,
      [transactionId],
    );
    return rows.map((row) => ({ source_id: row.source_id, amount_minor: Number(row.amount_minor) }));
  });
}

describe('personal finance', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
  });

  it('records an opening balance as a ledger movement, not a column', async () => {
    const account = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ create_account: string }>(
        'select public.create_account($1, $2, $3::public.account_type, $4::bigint, $5::date) as create_account',
        [world.workspaceId, 'Caja chica', 'CASH', 20000, '2026-06-01'],
      );
      return rows[0]!.create_account;
    });

    expect(await accountBalance(world, account)).toBe(20000);

    const funds = await asUser(world.ownerId, (client) =>
      client.query('select source_id, remaining_minor from public.source_available_funds where account_id = $1', [
        account,
      ]),
    );
    expect(funds.rows).toEqual([{ source_id: world.sources.initial, remaining_minor: '20000' }]);
  });

  it('keeps gross, fee and net coherent — the account only receives the net', async () => {
    const income = await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.twitch,
      gross: 20000,
      fee: 1200,
    });

    expect(income.net_amount_minor).toBe(18800);
    expect(await accountBalance(world, world.accounts.paypal)).toBe(18800);
  });

  it('funds an expense FIFO across sources (BR-67)', async () => {
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.clientWork,
      gross: 1500,
      on: '2026-06-05',
    });
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.twitch,
      gross: 9000,
      on: '2026-06-12',
    });

    const expense = await recordExpense(world, {
      account: world.accounts.paypal,
      category: world.categories.food,
      amount: 2000,
    });

    expect(await breakdown(world, expense.transaction_id)).toEqual([
      { source_id: world.sources.clientWork, amount_minor: 1500 },
      { source_id: world.sources.twitch, amount_minor: 500 },
    ]);
    expect(await accountBalance(world, world.accounts.paypal)).toBe(8500);
  });

  it('accepts a manual funding split', async () => {
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.clientWork,
      gross: 5000,
      on: '2026-06-05',
    });
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.twitch,
      gross: 5000,
      on: '2026-06-06',
    });

    const expense = await recordExpense(world, {
      account: world.accounts.paypal,
      category: world.categories.tech,
      amount: 3000,
      funding: [
        { source_id: world.sources.twitch, amount_minor: 1500 },
        { source_id: world.sources.clientWork, amount_minor: 1500 },
      ],
    });

    expect(await breakdown(world, expense.transaction_id)).toEqual(
      expect.arrayContaining([
        { source_id: world.sources.twitch, amount_minor: 1500 },
        { source_id: world.sources.clientWork, amount_minor: 1500 },
      ]),
    );
  });

  it('rejects a manual split that does not add up', async () => {
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.twitch,
      gross: 5000,
    });

    await expect(
      recordExpense(world, {
        account: world.accounts.paypal,
        category: world.categories.food,
        amount: 3000,
        funding: [{ source_id: world.sources.twitch, amount_minor: 2000 }],
      }),
    ).rejects.toThrow(/funding_mismatch/);
  });

  it('refuses to spend money that is not there', async () => {
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.twitch,
      gross: 1000,
    });

    await expect(
      recordExpense(world, {
        account: world.accounts.paypal,
        category: world.categories.food,
        amount: 5000,
      }),
    ).rejects.toThrow(/insufficient_funds/);
  });

  it('preserves the origin of the money through a transfer (BR-64)', async () => {
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.twitch,
      gross: 6000,
      on: '2026-06-05',
    });
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.clientWork,
      gross: 4000,
      on: '2026-06-06',
    });

    await asUser(world.ownerId, (client) =>
      client.query('select public.record_transfer($1, $2, $3, $4::bigint, $5::date, $6, $7, $8)', [
        world.workspaceId,
        world.accounts.paypal,
        world.accounts.bank,
        10000,
        '2026-06-20',
        'A la cuenta bancaria',
        null,
        null,
      ]),
    );

    expect(await accountBalance(world, world.accounts.paypal)).toBe(0);
    expect(await accountBalance(world, world.accounts.bank)).toBe(10000);

    const bankFunds = await asUser(world.ownerId, (client) =>
      client.query<{ source_id: string; remaining_minor: string }>(
        'select source_id, remaining_minor from public.source_available_funds where account_id = $1 order by remaining_minor desc',
        [world.accounts.bank],
      ),
    );
    expect(bankFunds.rows.map((row) => ({ source: row.source_id, amount: Number(row.remaining_minor) }))).toEqual([
      { source: world.sources.twitch, amount: 6000 },
      { source: world.sources.clientWork, amount: 4000 },
    ]);
  });

  it('does not count transfers as income or expense (BR-64)', async () => {
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.twitch,
      gross: 10000,
      on: '2026-06-05',
    });
    await asUser(world.ownerId, (client) =>
      client.query('select public.record_transfer($1, $2, $3, $4::bigint, $5::date, $6, $7, $8)', [
        world.workspaceId,
        world.accounts.paypal,
        world.accounts.bank,
        4000,
        '2026-06-20',
        null,
        null,
        null,
      ]),
    );

    const summary = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ month_summary: Record<string, number> }>(
        'select public.month_summary($1, $2::date) as month_summary',
        [world.workspaceId, '2026-06-01'],
      );
      return rows[0]!.month_summary;
    });

    expect(Number(summary.income_minor)).toBe(10000);
    expect(Number(summary.expenses_minor)).toBe(0);
    expect(Number(summary.net_minor)).toBe(10000);
  });

  it('reconciles a difference with an audited adjustment', async () => {
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.twitch,
      gross: 19000,
      on: '2026-06-05',
    });

    const result = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ reconcile_account: { difference_minor: number } }>(
        'select public.reconcile_account($1, $2::bigint, $3::date, $4, $5) as reconcile_account',
        [world.accounts.paypal, 18750, '2026-06-30', 'Comisión no registrada', null],
      );
      return rows[0]!.reconcile_account;
    });

    expect(Number(result.difference_minor)).toBe(-250);
    expect(await accountBalance(world, world.accounts.paypal)).toBe(18750);

    const audit = await asUser(world.ownerId, (client) =>
      client.query<{ event_type: string }>(
        "select event_type from public.audit_events where event_type = 'account.adjusted'",
      ),
    );
    expect(audit.rows).toHaveLength(1);
  });

  it('attributes money that appears out of nowhere to the unknown source', async () => {
    await asUser(world.ownerId, (client) =>
      client.query('select public.reconcile_account($1, $2::bigint, $3::date, $4, $5)', [
        world.accounts.bank,
        5000,
        '2026-06-30',
        'Saldo encontrado',
        null,
      ]),
    );

    const funds = await asUser(world.ownerId, (client) =>
      client.query('select source_id, remaining_minor from public.source_available_funds where account_id = $1', [
        world.accounts.bank,
      ]),
    );
    expect(funds.rows).toEqual([{ source_id: world.sources.initial, remaining_minor: '5000' }]);
  });

  it('keeps every invariant after a mixed sequence of operations', async () => {
    await recordIncome(world, {
      account: world.accounts.paypal,
      source: world.sources.twitch,
      gross: 18436,
      on: '2026-06-14',
    });
    await recordExpense(world, {
      account: world.accounts.paypal,
      category: world.categories.food,
      amount: 2000,
      on: '2026-06-15',
    });
    await asUser(world.ownerId, (client) =>
      client.query('select public.record_transfer($1, $2, $3, $4::bigint, $5::date, $6, $7, $8)', [
        world.workspaceId,
        world.accounts.paypal,
        world.accounts.bank,
        10000,
        '2026-06-16',
        null,
        null,
        null,
      ]),
    );
    await recordExpense(world, {
      account: world.accounts.bank,
      category: world.categories.tech,
      amount: 2500,
      on: '2026-06-17',
    });

    const checks = await asUser(world.ownerId, async (client) => {
      const balances = await client.query<{ account_id: string; balance_minor: string }>(
        'select account_id, balance_minor from public.account_balances where workspace_id = $1',
        [world.workspaceId],
      );
      const lots = await client.query<{ account_id: string; remaining: string }>(
        `select l.account_id, sum(l.amount_minor - app.lot_consumed(l.id))::text as remaining
         from public.funding_lots l
         where l.workspace_id = $1 and l.status = 'ACTIVE'
         group by l.account_id`,
        [world.workspaceId],
      );
      return { balances: balances.rows, lots: lots.rows };
    });

    // F-9 and the lot invariant agree for every account.
    for (const balance of checks.balances) {
      const lot = checks.lots.find((row) => row.account_id === balance.account_id);
      expect(Number(lot?.remaining ?? 0)).toBe(Number(balance.balance_minor));
    }
  });
});
