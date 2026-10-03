import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * The ledger, the month close and the upload tickets under concurrent calls.
 * Every set of locks is taken in one order; whatever the interleaving, the
 * books balance, a month closes once, and a ticket is spent once.
 */
const rpc = (userId: string, sql: string, values: unknown[]) => asUser(userId, async (c) => (await c.query(sql, values)).rows[0]);

async function ledgerBalances(world: World) {
  return asService(async (c) => ({
    balances: (await c.query('select account_id, balance_minor::text from public.account_balances where workspace_id = $1 order by account_id', [world.workspaceId])).rows,
    entriesSum: (await c.query<{ s: string }>('select coalesce(sum(e.amount_minor), 0)::text as s from public.finance_entries e join public.finance_transactions t on t.id = e.transaction_id where e.workspace_id = $1 and t.status = $2 and t.type = $3', [world.workspaceId, 'ACTIVE', 'TRANSFER'])).rows[0]!.s,
    lots: (await c.query<{ n: string }>('select count(*)::text as n from public.funding_lots l where l.workspace_id = $1 and app.lot_consumed(l.id) > l.amount_minor', [world.workspaceId])).rows[0]!.n,
  }));
}

describe('concurrency in the ledger', () => {
  it('ten transfers between the same two accounts at once: every entry pair balances, no lot is over-consumed', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    // Both accounts funded, so no transfer is refused for lack of money.
    for (const account of [world.accounts.paypal, world.accounts.bank]) {
      await asUser(world.ownerId, (c) =>
        c.query('select public.record_income($1, $2, $3, 50000::bigint, 0::bigint, $4::date, $5, null, null, null)', [world.workspaceId, account, world.sources.twitch, '2026-06-01', 'Fondo']),
      );
    }
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        rpc(world.ownerId, 'select public.record_transfer($1, $2, $3, 3000::bigint, $4::date, $5, null, $6) as r', [
          world.workspaceId, i % 2 ? world.accounts.paypal : world.accounts.bank, i % 2 ? world.accounts.bank : world.accounts.paypal, '2026-06-05', `T${i}`, randomUUID(),
        ]),
      ),
    );
    expect(results.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason))).toEqual([]);
    const after = await ledgerBalances(world);
    expect(after.entriesSum).toBe('0'); // every transfer is a balanced pair
    expect(after.lots).toBe('0');
    const total = after.balances.reduce((sum, row) => sum + Number((row as { balance_minor: string }).balance_minor), 0);
    expect(total).toBe(100000); // money moved between accounts, none created or lost
  });

  it('ten expenses funded FIFO at once never consume more than the lots hold', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await asUser(world.ownerId, (c) =>
      c.query('select public.record_income($1, $2, $3, 20000::bigint, 0::bigint, $4::date, $5, null, null, null)', [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-06-01', 'Fondo']),
    );
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        rpc(world.ownerId, 'select public.record_expense($1, $2, $3, 3000::bigint, $4::date, $5, null, null, $6) as r', [
          world.workspaceId, world.accounts.paypal, world.categories.food, '2026-06-10', `Gasto ${i}`, randomUUID(),
        ]),
      ),
    );
    // Some may be refused once the funds run out; none may corrupt the lots.
    for (const r of results) if (r.status === 'rejected') expect(String((r as PromiseRejectedResult).reason)).toMatch(/insufficient|funds|fondos|saldo/i);
    const after = await ledgerBalances(world);
    expect(after.lots).toBe('0');
    const consumed = await asService((c) => c.query<{ s: string }>('select coalesce(sum(amount_minor), 0)::text as s from public.source_allocations where workspace_id = $1 and kind = $2', [world.workspaceId, 'CONSUMPTION']));
    expect(Number(consumed.rows[0]!.s)).toBeLessThanOrEqual(20000);
  });

  it('closing the same month five times at once closes it exactly once', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => rpc(world.ownerId, 'select public.close_month($1, $2::date, $3) as r', [world.workspaceId, '2026-06-01', randomUUID()])),
    );
    const failures = results.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason));
    for (const f of failures) expect(f).toMatch(/already|ya está cerrado|closed|unique/i);
    const closures = await asService((c) => c.query('select count(*)::int as n, count(*) filter (where status = $2)::int as closed from public.monthly_closures where workspace_id = $1', [world.workspaceId, 'CLOSED']));
    expect(closures.rows[0]).toMatchObject({ n: 1, closed: 1 });
    const events = await asService((c) => c.query<{ n: number }>('select count(*)::int as n from public.monthly_closure_events e join public.monthly_closures m on m.id = e.closure_id where m.workspace_id = $1', [world.workspaceId]));
    expect(events.rows[0]!.n).toBe(1);
  });

  it('one signature ticket, two signatures at once: exactly one confirmation, one consumed ticket', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const week = (await listPeriods(world))[0]!.billing_period_id as string;
    const paid = await rpc(world.ownerId, 'select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r', [
      world.agreementId, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, JSON.stringify([{ billing_period_id: week, amount_minor: 7500 }]),
    ]) as { r: { payment_id: string } };
    await rpc(world.ownerId, 'select public.request_payment_confirmation($1, null, $2, 14) as r', [paid.r.payment_id, 'c'.repeat(40)]);
    const ticket = await signatureTicket(world, world.clientId);
    const results = await Promise.allSettled([
      rpc(world.clientId, 'select public.confirm_payment_request($1, $2) as r', ['c'.repeat(40), ticket.ticketId]),
      rpc(world.clientId, 'select public.confirm_payment_request($1, $2) as r', ['c'.repeat(40), ticket.ticketId]),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const state = await asService((c) => c.query('select (select count(*)::int from public.payment_confirmations) as confirmations, (select count(*)::int from public.storage_uploads where consumed_at is not null) as consumed'));
    expect(state.rows[0]).toEqual({ confirmations: 1, consumed: 1 });
  });
});
