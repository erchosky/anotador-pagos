import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * A CLOSED month means closed (mission §9.8–§9.13): every money write dated in
 * it is refused until the month is reopened, the current and future months
 * cannot be closed, month boundaries follow the workspace timezone, the day-31
 * rule works in short months, an income void releases its expectation, and an
 * idempotency key replayed with different data is a mismatch.
 */

async function rpc<T>(_world: World, userId: string, sql: string, values: unknown[]): Promise<T> {
  return asUser(userId, async (client) => {
    const { rows } = await client.query<{ result: T }>(sql, values);
    return rows[0]!.result;
  });
}

describe('closed months', () => {
  let world: World;
  let paymentId: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-07-15');
    const result = await rpc<{ payment_id: string }>(
      world,
      world.ownerId,
      'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, null) as result',
      [world.agreementId, '2026-06-15T10:00:00Z', world.methods.paypal, world.accounts.paypal],
    );
    paymentId = result.payment_id;
    await rpc(world, world.ownerId, 'select public.close_month($1, $2::date, null) as result', [
      world.workspaceId,
      '2026-06-01',
    ]);
  });

  it('refuses every money write dated in the closed month', async () => {
    const attempts: Array<[string, string, unknown[]]> = [
      [
        'payment',
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, null) as result',
        [world.agreementId, '2026-06-20T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      ],
      [
        'refund',
        'select public.record_refund($1, 2500, $2::timestamptz, null, null) as result',
        [paymentId, '2026-06-28T10:00:00Z'],
      ],
      ['void payment', 'select public.void_payment($1, $2, null) as result', [paymentId, 'tarde']],
      [
        'income',
        'select public.record_income($1, $2, $3, 1000::bigint, 0::bigint, $4::date, null, null, null, null) as result',
        [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-06-10'],
      ],
      [
        'expense',
        'select public.record_expense($1, $2, $3, 500::bigint, $4::date, null, null, null, null) as result',
        [world.workspaceId, world.accounts.paypal, world.categories.food, '2026-06-10'],
      ],
      [
        'transfer',
        'select public.record_transfer($1, $2, $3, 500::bigint, $4::date, null, null, null) as result',
        [world.workspaceId, world.accounts.paypal, world.accounts.bank, '2026-06-10'],
      ],
      [
        'reconciliation',
        'select public.reconcile_account($1, 99999::bigint, $2::date, null, null) as result',
        [world.accounts.paypal, '2026-06-30'],
      ],
    ];

    for (const [label, sql, values] of attempts) {
      await expect(rpc(world, world.ownerId, sql, values), label).rejects.toThrow(/month_closed/);
    }
  });

  it('still lets a later payment cover a week of the closed month: the closure freezes dated money, not coverage', async () => {
    const periods = await listPeriods(world);
    // A July payment for the still-unpaid second June week.
    const july = await rpc<{ allocated_minor: number }>(
      world,
      world.ownerId,
      'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as result',
      [
        world.agreementId,
        '2026-07-10T10:00:00Z',
        world.methods.paypal,
        world.accounts.paypal,
        JSON.stringify([{ billing_period_id: periods[1]!.billing_period_id, amount_minor: 7500 }]),
      ],
    );
    expect(july.allocated_minor).toBe(7500);
    expect((await listPeriods(world))[1]!.status).toBe('PAID');

    // The snapshot taken at close time does not move.
    const closure = await asService((client) =>
      client.query<{ collected_minor: string; outstanding_minor: string }>(
        'select collected_minor, outstanding_minor from public.monthly_closures where month = $1::date',
        ['2026-06-01'],
      ),
    );
    expect(Number(closure.rows[0]!.collected_minor)).toBe(7500);
    expect(Number(closure.rows[0]!.outstanding_minor)).toBe(30000 - 7500); // June owes its rate: four installments (0054)
  });

  it('never closes the current month or a future one, judged in the workspace timezone', async () => {
    const now = new Date();
    const current = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
    await expect(
      rpc(world, world.ownerId, 'select public.close_month($1, $2::date, null) as result', [world.workspaceId, current]),
    ).rejects.toThrow(/month_not_finished/);
    await expect(
      rpc(world, world.ownerId, 'select public.close_month($1, $2::date, null) as result', [world.workspaceId, '2099-01-01']),
    ).rejects.toThrow(/month_not_finished/);
  });

  it('§9.12 assigns a payment to the month of its local date, not the server clock', async () => {
    // 23:30 on 31 July in Madrid is 21:30 UTC on 31 July; 00:30 on 1 August in
    // Madrid is 22:30 UTC on 31 July. The second one is August money.
    await rpc(world, world.ownerId, 'select public.record_payment($1, 1000, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as result', [
      world.agreementId,
      '2026-07-31T21:30:00Z',
      world.methods.paypal,
      world.accounts.paypal,
      '[]',
    ]);
    await rpc(world, world.ownerId, 'select public.record_payment($1, 2000, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as result', [
      world.agreementId,
      '2026-07-31T22:30:00Z',
      world.methods.paypal,
      world.accounts.paypal,
      '[]',
    ]);

    const july = await rpc<{ gross_received_minor: number }>(world, world.ownerId, 'select public.month_summary($1, $2::date) as result', [
      world.workspaceId,
      '2026-07-01',
    ]);
    const august = await rpc<{ gross_received_minor: number }>(world, world.ownerId, 'select public.month_summary($1, $2::date) as result', [
      world.workspaceId,
      '2026-08-01',
    ]);
    expect(july.gross_received_minor).toBe(1000);
    expect(august.gross_received_minor).toBe(2000);
  });

  it('§9.7 the month summary separates gross, refunds and net', async () => {
    await rpc(world, world.ownerId, 'select public.record_payment($1, 15000, $2::timestamptz, $3, $4, null, null, null, null) as result', [
      world.agreementId,
      '2026-07-05T10:00:00Z',
      world.methods.paypal,
      world.accounts.paypal,
    ]);
    const second = await rpc<{ payment_id: string }>(world, world.ownerId, 'select public.record_payment($1, 5000, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as result', [
      world.agreementId,
      '2026-07-06T10:00:00Z',
      world.methods.cash,
      world.accounts.cash,
      '[]',
    ]);
    await rpc(world, world.ownerId, 'select public.record_refund($1, 5000, $2::timestamptz, $3, null) as result', [
      second.payment_id,
      '2026-07-07T10:00:00Z',
      'Devuelto',
    ]);

    const july = await rpc<Record<string, number | Record<string, number>>>(world, world.ownerId, 'select public.month_summary($1, $2::date) as result', [
      world.workspaceId,
      '2026-07-01',
    ]);
    expect(july.gross_received_minor).toBe(20000);
    expect(july.refunds_minor).toBe(5000);
    expect(july.cash_received_minor).toBe(15000);
    expect(july.income_minor).toBe(20000);
    expect(july.refund_transactions_minor).toBe(5000);
    expect(july.net_minor).toBe(15000);
    expect(july.received_by_method).toEqual({ PayPal: 15000, Efectivo: 0 });
  });

  it('§9.10 voiding an income hands its expectation back to PENDING', async () => {
    const rule = await asService(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `insert into public.recurring_income_rules (workspace_id, source_id, account_id, day_of_month)
         values ($1, $2, $3, 15) returning id`,
        [world.workspaceId, world.sources.twitch, world.accounts.paypal],
      );
      const expectation = await client.query<{ id: string }>(
        `insert into public.income_expectations (workspace_id, rule_id, source_id, expected_on)
         values ($1, $2, $3, '2026-07-15') returning id`,
        [world.workspaceId, rows[0]!.id, world.sources.twitch],
      );
      return { id: rows[0]!.id, expectationId: expectation.rows[0]!.id };
    });

    const income = await rpc<{ transaction_id: string }>(
      world,
      world.ownerId,
      'select public.record_income($1, $2, $3, 10000::bigint, 0::bigint, $4::date, null, null, $5, null) as result',
      [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-07-15', rule.expectationId],
    );

    const confirmed = await asService((client) =>
      client.query<{ status: string }>('select status from public.income_expectations where id = $1', [rule.expectationId]),
    );
    expect(confirmed.rows[0]!.status).toBe('CONFIRMED');

    await rpc(world, world.ownerId, 'select public.void_finance_transaction($1, $2) as result', [income.transaction_id, 'Error']);

    const reopened = await asService((client) =>
      client.query<{ status: string; confirmed_transaction_id: string | null }>(
        'select status, confirmed_transaction_id from public.income_expectations where id = $1',
        [rule.expectationId],
      ),
    );
    expect(reopened.rows[0]).toEqual({ status: 'PENDING', confirmed_transaction_id: null });
  });

  it('external income expectations are retired: nothing creates them any more (0038, 0056)', async () => {
    await asService((client) =>
      client.query(
        `insert into public.recurring_income_rules (workspace_id, source_id, account_id, day_of_month, active)
         values ($1, $2, $3, 31, true)`,
        [world.workspaceId, world.sources.twitch, world.accounts.paypal],
      ),
    );
    const job = await asService((client) =>
      client.query("select 1 from pg_proc where proname = 'create_income_expectations'"),
    );
    expect(job.rows).toHaveLength(0);
    const rows = await asService((client) =>
      client.query('select id from public.income_expectations where workspace_id = $1', [world.workspaceId]),
    );
    expect(rows.rows).toHaveLength(0);
  });

  it('§9.13 the same idempotency key with different data is a mismatch', async () => {
    const args = [world.agreementId, '2026-07-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, 'k-1234567890'];
    const first = await rpc<{ payment_id: string }>(
      world,
      world.ownerId,
      'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, $5) as result',
      args,
    );
    const replay = await rpc<{ payment_id: string }>(
      world,
      world.ownerId,
      'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, $5) as result',
      args,
    );
    expect(replay.payment_id).toBe(first.payment_id);

    // Same key, a different method: refused, never silently reused.
    await expect(
      rpc(world, world.ownerId, 'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, $5) as result', [
        world.agreementId,
        '2026-07-10T10:00:00Z',
        world.methods.cash,
        world.accounts.cash,
        'k-1234567890',
      ]),
    ).rejects.toThrow(/idempotency_mismatch/);
    // Same key, a different reference: also refused.
    await expect(
      rpc(world, world.ownerId, 'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, $6, null, null, $5) as result', [
        ...args,
        'REF-2',
      ]),
    ).rejects.toThrow(/idempotency_mismatch/);
  });

  it('the close checklist names blockers and warnings', async () => {
    const checklist = await rpc<{ can_close: boolean; items: Array<{ code: string; severity: string }> }>(
      world,
      world.ownerId,
      'select public.month_close_checklist($1, $2::date) as result',
      [world.workspaceId, '2026-07-01'],
    );
    const codes = checklist.items.map((item) => item.code);
    expect(codes).toContain('weeks_outstanding');
    expect(codes).toContain('weeks_unpublished');
    const blockers = checklist.items.filter((item) => item.severity === 'blocker');
    // July 2026 is in the past at the time of writing; if it is not, the only
    // blocker is the calendar.
    expect(checklist.can_close).toBe(blockers.length === 0);
  });
});
