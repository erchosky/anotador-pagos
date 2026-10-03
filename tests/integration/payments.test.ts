import { beforeEach, describe, expect, it } from 'vitest';
import { asUser } from '../helpers/db';
import { accountBalance, ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

async function recordPayment(
  world: World,
  options: {
    amount: number;
    paidAt?: string;
    allocations?: Array<{ billing_period_id: string; amount_minor: number }> | null;
    idempotencyKey?: string | null;
  },
) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ record_payment: Record<string, unknown> }>(
      `select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, $6, $7, $8::jsonb, $9) as record_payment`,
      [
        world.agreementId,
        options.amount,
        options.paidAt ?? '2026-06-25T10:00:00Z',
        world.methods.paypal,
        world.accounts.paypal,
        null,
        null,
        options.allocations ? JSON.stringify(options.allocations) : null,
        options.idempotencyKey ?? null,
      ],
    );
    return rows[0]!.record_payment as {
      payment_id: string;
      allocated_minor: number;
      unallocated_minor: number;
    };
  });
}

describe('payments', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
  });

  it('pays one week fully and mirrors the money into the personal ledger', async () => {
    const result = await recordPayment(world, { amount: 7500 });
    const periods = await listPeriods(world);

    expect(result.allocated_minor).toBe(7500);
    expect(result.unallocated_minor).toBe(0);
    expect(periods[0]!.status).toBe('PAID');
    expect(Number(periods[0]!.allocated_minor)).toBe(7500);
    expect(await accountBalance(world, world.accounts.paypal)).toBe(7500);

    const funding = await asUser(world.ownerId, (client) =>
      client.query('select source_id, remaining_minor from public.source_available_funds where account_id = $1', [
        world.accounts.paypal,
      ]),
    );
    expect(funding.rows).toEqual([
      { source_id: world.sources.clientWork, remaining_minor: '7500' },
    ]);
  });

  it('covers several weeks with one payment, oldest first', async () => {
    const result = await recordPayment(world, { amount: 15000 });
    const periods = await listPeriods(world);

    expect(result.allocated_minor).toBe(15000);
    expect(periods.map((p) => p.status)).toEqual(['PAID', 'PAID', 'PENDING', 'PENDING']);
  });

  it('handles partial payments', async () => {
    await recordPayment(world, { amount: 5000 });
    let periods = await listPeriods(world);
    expect(periods[0]!.status).toBe('PARTIAL');
    expect(Number(periods[0]!.outstanding_minor)).toBe(2500);

    await recordPayment(world, { amount: 2500 });
    periods = await listPeriods(world);
    expect(periods[0]!.status).toBe('PAID');
    expect(Number(periods[0]!.outstanding_minor)).toBe(0);
  });

  it('never overpays automatically, leaving the remainder as credit (BR-44)', async () => {
    const result = await recordPayment(world, { amount: 40000 });
    const periods = await listPeriods(world);

    expect(result.allocated_minor).toBe(30000); // four weeks of 75
    expect(result.unallocated_minor).toBe(10000);
    expect(periods.every((p) => p.status === 'PAID')).toBe(true);
  });

  it('allows an explicit overpayment of a single week', async () => {
    const periods = await listPeriods(world);
    await recordPayment(world, {
      amount: 9000,
      allocations: [{ billing_period_id: periods[0]!.billing_period_id as string, amount_minor: 9000 }],
    });

    const updated = await listPeriods(world);
    expect(updated[0]!.status).toBe('OVERPAID');
    expect(Number(updated[0]!.allocated_minor)).toBe(9000);
  });

  it('refuses to allocate more than the payment itself', async () => {
    const periods = await listPeriods(world);
    await expect(
      recordPayment(world, {
        amount: 7500,
        allocations: [
          { billing_period_id: periods[0]!.billing_period_id as string, amount_minor: 7500 },
          { billing_period_id: periods[1]!.billing_period_id as string, amount_minor: 7500 },
        ],
      }),
    ).rejects.toThrow(/allocation_exceeds_payment/);
  });

  it('is idempotent: the same key twice records one payment', async () => {
    const first = await recordPayment(world, { amount: 7500, idempotencyKey: 'double-tap-0001' });
    const second = await recordPayment(world, { amount: 7500, idempotencyKey: 'double-tap-0001' });

    expect(second.payment_id).toBe(first.payment_id);

    const count = await asUser(world.ownerId, (client) =>
      client.query<{ count: string }>('select count(*)::text from public.payments'),
    );
    expect(count.rows[0]!.count).toBe('1');
  });

  it('rejects the same key with different data', async () => {
    await recordPayment(world, { amount: 7500, idempotencyKey: 'conflicting-key-1' });
    await expect(
      recordPayment(world, { amount: 5000, idempotencyKey: 'conflicting-key-1' }),
    ).rejects.toThrow(/idempotency_mismatch/);
  });

  it('refunds by reversing allocations, newest first, and returns the money', async () => {
    const payment = await recordPayment(world, { amount: 15000 });

    await asUser(world.ownerId, (client) =>
      client.query('select public.record_refund($1, $2::bigint, $3::timestamptz, $4, $5)', [
        payment.payment_id,
        7500,
        '2026-06-26T10:00:00Z',
        'Semana duplicada',
        null,
      ]),
    );

    const periods = await listPeriods(world);
    expect(periods.map((p) => p.status)).toEqual(['PAID', 'PENDING', 'PENDING', 'PENDING']);
    expect(await accountBalance(world, world.accounts.paypal)).toBe(7500);

    const original = await asUser(world.ownerId, (client) =>
      client.query('select status from public.payments where id = $1', [payment.payment_id]),
    );
    expect(original.rows[0]!.status).toBe('RECORDED'); // history preserved
  });

  it('refuses to refund more than the original payment', async () => {
    const payment = await recordPayment(world, { amount: 7500 });
    await expect(
      asUser(world.ownerId, (client) =>
        client.query('select public.record_refund($1, $2::bigint, $3::timestamptz, $4, $5)', [
          payment.payment_id,
          10000,
          '2026-06-26T10:00:00Z',
          null,
          null,
        ]),
      ),
    ).rejects.toThrow(/refund_exceeds_payment/);
  });

  it('voids a payment: everything is reversed, nothing is deleted', async () => {
    const payment = await recordPayment(world, { amount: 15000 });

    await asUser(world.ownerId, (client) =>
      client.query('select public.void_payment($1, $2, $3)', [payment.payment_id, 'Registrado por error', null]),
    );

    const periods = await listPeriods(world);
    expect(periods.every((p) => p.status === 'PENDING')).toBe(true);
    expect(await accountBalance(world, world.accounts.paypal)).toBe(0);

    const stored = await asUser(world.ownerId, (client) =>
      client.query('select status, void_reason from public.payments where id = $1', [payment.payment_id]),
    );
    expect(stored.rows[0]).toMatchObject({ status: 'VOIDED', void_reason: 'Registrado por error' });
  });

  it('writes an audit event for every money movement', async () => {
    const payment = await recordPayment(world, { amount: 7500 });
    await asUser(world.ownerId, (client) =>
      client.query('select public.void_payment($1, $2, $3)', [payment.payment_id, null, null]),
    );

    const events = await asUser(world.ownerId, (client) =>
      client.query<{ event_type: string }>(
        'select event_type from public.audit_events order by created_at',
      ),
    );
    expect(events.rows.map((row) => row.event_type)).toContain('payment.created');
    expect(events.rows.map((row) => row.event_type)).toContain('payment.voided');
  });
});
