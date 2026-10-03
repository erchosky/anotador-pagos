import { describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld } from '../helpers/world';

/**
 * The critical V1 invariant: a CLIENT's signature is evidence and nothing
 * else. Every financial table and derived figure is snapshotted before the
 * confirmation and compared, row by row, after it. The only rows allowed to
 * appear are the confirmation itself, its audit line, the notification, the
 * spent upload ticket and the request's read receipt.
 */

/** The financial state, as JSON, in a stable order. */
async function financialState(workspaceId: string): Promise<Record<string, unknown>> {
  return asService(async (c) => {
    const table = async (sql: string) => (await c.query(sql, [workspaceId])).rows;
    return {
      payments: await table('select * from public.payments where workspace_id = $1 order by id'),
      payment_allocations: await table('select * from public.payment_allocations where workspace_id = $1 order by id'),
      billing_periods: await table('select * from public.billing_periods where workspace_id = $1 order by id'),
      period_balances: await table('select * from public.billing_period_balances where workspace_id = $1 order by billing_period_id'),
      period_statuses: await table('select id, status::text as status, app.period_allocated(id)::text as allocated from public.billing_periods where workspace_id = $1 order by id'),
      finance_transactions: await table('select * from public.finance_transactions where workspace_id = $1 order by id'),
      finance_entries: await table('select * from public.finance_entries where workspace_id = $1 order by id'),
      funding_lots: await table('select * from public.funding_lots where workspace_id = $1 order by id'),
      source_allocations: await table('select * from public.source_allocations where workspace_id = $1 order by id'),
      account_balances: await table('select * from public.account_balances where workspace_id = $1 order by account_id'),
      payment_available: await table('select id, app.payment_allocated(id)::text as allocated, app.payment_refunded(id)::text as refunded, app.payment_available(id)::text as available from public.payments where workspace_id = $1 order by id'),
      monthly_closures: await table('select * from public.monthly_closures where workspace_id = $1 order by id'),
    };
  });
}

describe('a payment confirmation changes no money', () => {
  it.each([
    ['one week, fully covered', 7500, (a: string) => [{ billing_period_id: a, amount_minor: 7500 }]],
    ['partial payment', 3000, (a: string) => [{ billing_period_id: a, amount_minor: 3000 }]],
    ['two weeks from one payment', 15000, (a: string, b: string) => [{ billing_period_id: a, amount_minor: 7500 }, { billing_period_id: b, amount_minor: 7500 }]],
  ])('%s: the financial state before and after the signature is identical', async (_label, amount, plan) => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const periods = await listPeriods(world);
    const [a, b] = [periods[0]!.billing_period_id as string, periods[1]!.billing_period_id as string];

    // 1 · The OWNER records the money that arrived. It is money at once.
    const { rows } = await asUser(world.ownerId, (c) =>
      c.query<{ r: { payment_id: string } }>('select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, $6::jsonb, null) as r', [
        world.agreementId,
        amount,
        '2026-06-10T10:00:00Z',
        world.methods.paypal,
        world.accounts.paypal,
        JSON.stringify(plan(a, b)),
      ]),
    );
    const paymentId = rows[0]!.r.payment_id;
    const afterRecording = await financialState(world.workspaceId);
    expect(afterRecording.payments).toHaveLength(1);
    const paypal = (afterRecording.account_balances as Array<{ account_id: string; balance_minor: string }>).find((row) => row.account_id === world.accounts.paypal);
    expect(paypal?.balance_minor).toBe(String(amount));

    // 2 · The OWNER asks for a signature; the request itself moves nothing.
    await asUser(world.ownerId, (c) => c.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, 'm'.repeat(40)]));
    expect(await financialState(world.workspaceId)).toEqual(afterRecording);

    // 3 · The CLIENT signs.
    const ticket = await signatureTicket(world, world.clientId);
    const before = await financialState(world.workspaceId);
    const rowCounts = async () =>
      asService(async (c) => {
        const count = async (t: string) => Number((await c.query<{ n: string }>(`select count(*)::text as n from public.${t}`)).rows[0]!.n);
        return {
          confirmations: await count('payment_confirmations'),
          audit: await count('audit_events'),
          notifications: await count('notifications'),
          payments: await count('payments'),
          allocations: await count('payment_allocations'),
          entries: await count('finance_entries'),
          lots: await count('funding_lots'),
        };
      });
    const countsBefore = await rowCounts();

    await asUser(world.clientId, (c) => c.query('select public.confirm_payment_request($1, $2)', ['m'.repeat(40), ticket.ticketId]));

    // 4 · Byte for byte the same financial state...
    const after = await financialState(world.workspaceId);
    expect(after).toEqual(before);
    expect(after).toEqual(afterRecording);

    // ...and the only new rows are evidence.
    const countsAfter = await rowCounts();
    expect(countsAfter).toEqual({
      ...countsBefore,
      confirmations: countsBefore.confirmations + 1,
      audit: countsBefore.audit + 1,
      notifications: countsBefore.notifications + 1,
    });

    // 5 · The week's status is what recording made it, not what signing did.
    const status = (await listPeriods(world)).find((p) => p.billing_period_id === a)!.status;
    expect(status).toBe(amount >= 7500 ? 'PAID' : 'PARTIAL');
  });
});
