import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asServiceAs, asUser } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { accountBalance, ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Refunds and their voids, end to end (mission §9.1–§9.6).
 *
 * The property under test is simple to state: after `payment → refund → void
 * refund` every derived number — the week's status, the payment's available
 * money, the account balance, the funding lots — is exactly what it was before
 * the refund existed.
 */

async function recordPayment(world: World, amount: number, allocations?: Array<{ billing_period_id: string; amount_minor: number }>) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ record_payment: { payment_id: string } }>(
      `select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, $6, $7, $8::jsonb, $9) as record_payment`,
      [
        world.agreementId,
        amount,
        '2026-06-25T10:00:00Z',
        world.methods.paypal,
        world.accounts.paypal,
        null,
        null,
        allocations ? JSON.stringify(allocations) : null,
        null,
      ],
    );
    return rows[0]!.record_payment.payment_id;
  });
}

async function recordRefund(world: World, paymentId: string, amount: number) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ record_refund: { refund_id: string } }>(
      `select public.record_refund($1, $2::bigint, $3::timestamptz, $4, $5) as record_refund`,
      [paymentId, amount, '2026-06-26T10:00:00Z', 'Devolución', null],
    );
    return rows[0]!.record_refund.refund_id;
  });
}

async function voidPayment(world: World, paymentId: string, reason = 'Error') {
  return asUser(world.ownerId, (client) =>
    client.query('select public.void_payment($1, $2, $3)', [paymentId, reason, null]),
  );
}

async function paymentBalance(world: World, paymentId: string) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{
      allocated_minor: string;
      refunded_minor: string;
      unallocated_minor: string;
      status: string;
    }>('select allocated_minor, refunded_minor, unallocated_minor, status from public.payment_balances where payment_id = $1', [
      paymentId,
    ]);
    const row = rows[0]!;
    return {
      allocated: Number(row.allocated_minor),
      refunded: Number(row.refunded_minor),
      unallocated: Number(row.unallocated_minor),
      status: row.status,
    };
  });
}

async function lotsSnapshot(world: World) {
  return asService(async (client) => {
    const { rows } = await client.query<{ source_id: string; account_id: string; remaining_minor: string }>(
      `select source_id, account_id, remaining_minor::text from public.source_available_funds
       where workspace_id = $1 order by account_id, source_id`,
      [world.workspaceId],
    );
    return rows;
  });
}

describe('refund integrity', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
  });

  it('§9.1 voiding a refund restores the ledger, the lots and the week', async () => {
    const paymentId = await recordPayment(world, 7500);
    const before = {
      periods: await listPeriods(world),
      balance: await accountBalance(world, world.accounts.paypal),
      lots: await lotsSnapshot(world),
      payment: await paymentBalance(world, paymentId),
    };
    expect(before.periods[0]!.status).toBe('PAID');

    const refundId = await recordRefund(world, paymentId, 7500);
    const during = await listPeriods(world);
    expect(during[0]!.status).toBe('PENDING');
    expect(await accountBalance(world, world.accounts.paypal)).toBe(0);

    await voidPayment(world, refundId, 'Reembolso registrado por error');

    const after = {
      periods: await listPeriods(world),
      balance: await accountBalance(world, world.accounts.paypal),
      lots: await lotsSnapshot(world),
      payment: await paymentBalance(world, paymentId),
    };

    expect(after.periods).toEqual(before.periods);
    expect(after.balance).toBe(before.balance);
    expect(after.lots).toEqual(before.lots);
    expect(after.payment).toEqual(before.payment);

    // The refund row survives, marked as voided, and its ledger mirror too.
    const refundRow = await asService((client) =>
      client.query<{ status: string; void_reason: string | null }>('select status, void_reason from public.payments where id = $1', [refundId]),
    );
    expect(refundRow.rows[0]).toEqual({ status: 'VOIDED', void_reason: 'Reembolso registrado por error' });
    const mirror = await asService((client) =>
      client.query<{ status: string }>(`select status from public.finance_transactions where payment_id = $1`, [refundId]),
    );
    expect(mirror.rows.map((r) => r.status)).toEqual(['VOIDED']);
  });

  it('§9.6 PAID → partial refund → PARTIAL → void refund → PAID', async () => {
    const paymentId = await recordPayment(world, 7500);
    const refundId = await recordRefund(world, paymentId, 2500);
    expect((await listPeriods(world))[0]!.status).toBe('PARTIAL');
    await voidPayment(world, refundId);
    expect((await listPeriods(world))[0]!.status).toBe('PAID');
  });

  it('§9.2 the available money of a payment takes refunds into account', async () => {
    // 150 €, only 50 € allocated, then 50 € refunded: 50 € available, not 100 €.
    const periods = await listPeriods(world);
    const paymentId = await recordPayment(world, 15000, [
      { billing_period_id: periods[0]!.billing_period_id as string, amount_minor: 5000 },
    ]);
    await recordRefund(world, paymentId, 5000);

    // The refund comes out of the spare credit, so the week stays paid.
    const balance = await paymentBalance(world, paymentId);
    expect(balance.allocated).toBe(5000);
    expect(balance.refunded).toBe(5000);
    expect(balance.unallocated).toBe(5000);
    expect((await listPeriods(world))[0]!.status).toBe('PARTIAL');
  });

  it('a refund larger than the spare credit takes the rest back from the newest week', async () => {
    const periods = await listPeriods(world);
    const paymentId = await recordPayment(world, 15000, [
      { billing_period_id: periods[0]!.billing_period_id as string, amount_minor: 7500 },
      { billing_period_id: periods[1]!.billing_period_id as string, amount_minor: 5000 },
    ]);
    // 2 500 € spare; refunding 5 000 € takes 2 500 € from the second week.
    await recordRefund(world, paymentId, 5000);
    const after = await listPeriods(world);
    expect(after[0]!.status).toBe('PAID');
    expect(Number(after[1]!.allocated_minor)).toBe(2500);
    const balance = await paymentBalance(world, paymentId);
    expect(balance).toEqual({ allocated: 10000, refunded: 5000, unallocated: 0, status: 'RECORDED' });
  });

  it('§9.3 refunded money can never be allocated afterwards', async () => {
    const periods = await listPeriods(world);
    const paymentId = await recordPayment(world, 15000, [
      { billing_period_id: periods[0]!.billing_period_id as string, amount_minor: 5000 },
    ]);
    await recordRefund(world, paymentId, 5000);

    // 50 € are free; 100 € would be the refunded money again. The OWNER's
    // session cannot write allocations at all; the limit trigger guards the
    // privileged paths (functions, restore).
    await expect(
      asUser(world.ownerId, (client) =>
        client.query(
          `insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor)
           values ($1, $2, $3, 10000)`,
          [world.workspaceId, paymentId, periods[1]!.billing_period_id],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asServiceAs(world.ownerId, (client) =>
        client.query(
          `insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor)
           values ($1, $2, $3, 10000)`,
          [world.workspaceId, paymentId, periods[1]!.billing_period_id],
        ),
      ),
    ).rejects.toThrow(/allocation_exceeds/);

    await asServiceAs(world.ownerId, (client) =>
      client.query(
        `insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor)
         values ($1, $2, $3, 5000)`,
        [world.workspaceId, paymentId, periods[1]!.billing_period_id],
      ),
    );
    expect((await paymentBalance(world, paymentId)).unallocated).toBe(0);
  });

  it('§9.5 a voided payment contributes nothing to any week', async () => {
    const paymentId = await recordPayment(world, 7500);
    await voidPayment(world, paymentId);
    const periods = await listPeriods(world);
    expect(periods[0]!.status).toBe('PENDING');
    expect(Number(periods[0]!.allocated_minor)).toBe(0);
    const balance = await paymentBalance(world, paymentId);
    expect(balance.status).toBe('VOIDED');
    expect(balance.allocated).toBe(0);
  });

  it('§9.4 a voided payment closes its pending confirmation and cannot be signed', async () => {
    const paymentId = await recordPayment(world, 7500);
    const token = 'x'.repeat(40);
    await asUser(world.ownerId, (client) =>
      client.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, token]),
    );
    await voidPayment(world, paymentId);

    const request = await asService((client) =>
      client.query<{ revoked_at: string | null }>(
        'select revoked_at from public.payment_confirmation_requests where payment_id = $1',
        [paymentId],
      ),
    );
    expect(request.rows[0]!.revoked_at).not.toBeNull();

    const signature = (await signatureTicket(world, world.clientId)).ticketId;
    await expect(
      asUser(world.clientId, (client) => client.query('select public.confirm_payment_for_payment($1, $2)', [paymentId, signature])),
    ).rejects.toThrow();
    await expect(
      asUser(world.clientId, (client) => client.query('select public.confirm_payment_request($1, $2)', [token, signature])),
    ).rejects.toThrow();
  });
});
