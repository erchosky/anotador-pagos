import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * A confirmation request is a frozen snapshot of a payment. Once the money it
 * describes changes — a refund, a new split, a void — nobody may sign it:
 * the request is revoked by the mutation itself, `confirm_payment_request`
 * refuses independently of what the screen showed, and the read model says
 * `payment_changed_since` so the form is never rendered. And, as always, a
 * signature that does go through moves no money.
 */
const TOKEN = () => randomUUID().replace(/-/g, '') + 'abcdefgh';

async function recordAndAsk(world: World, amount: number, plan: Array<{ billing_period_id: string; amount_minor: number }>) {
  const { rows } = await asUser(world.ownerId, (c) =>
    c.query<{ r: { payment_id: string } }>('select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, $6::jsonb, null) as r', [
      world.agreementId, amount, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, JSON.stringify(plan),
    ]),
  );
  const token = TOKEN();
  await asUser(world.ownerId, (c) => c.query('select public.request_payment_confirmation($1, null, $2, 14)', [rows[0]!.r.payment_id, token]));
  return { paymentId: rows[0]!.r.payment_id, token };
}

const readByToken = (world: World, token: string) =>
  asUser(world.clientId, async (c) => (await c.query<{ r: Record<string, unknown> }>('select public.confirmation_request_by_token($1) as r', [token])).rows[0]!.r);

const sign = async (world: World, token: string) => {
  const ticket = await signatureTicket(world, world.clientId);
  return asUser(world.clientId, (c) => c.query('select public.confirm_payment_request($1, $2)', [token, ticket.ticketId]));
};

const signInApp = async (world: World, paymentId: string) => {
  const ticket = await signatureTicket(world, world.clientId);
  return asUser(world.clientId, (c) => c.query('select public.confirm_payment_for_payment($1, $2)', [paymentId, ticket.ticketId]));
};

const money = (workspaceId: string) =>
  asService(async (c) => ({
    payments: (await c.query('select id, kind, status, amount_minor::text from public.payments where workspace_id = $1 order by id', [workspaceId])).rows,
    allocations: (await c.query('select payment_id, billing_period_id, kind, amount_minor::text from public.payment_allocations where workspace_id = $1 order by id', [workspaceId])).rows,
    balances: (await c.query('select account_id, balance_minor::text from public.account_balances where workspace_id = $1 order by account_id', [workspaceId])).rows,
    periods: (await c.query('select billing_period_id, status::text, allocated_minor::text from public.billing_period_balances where workspace_id = $1 order by billing_period_id', [workspaceId])).rows,
  }));

describe('a confirmation request dies with the money it describes', () => {
  async function world() {
    const w = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(w, '2026-06-20');
    const periods = await listPeriods(w);
    return { w, a: periods[0]!.billing_period_id as string, b: periods[1]!.billing_period_id as string };
  }

  it('refund from credit → the pending request is revoked, the read model says changed, the signature is refused', async () => {
    const { w, a } = await world();
    const { paymentId, token } = await recordAndAsk(w, 10000, [{ billing_period_id: a, amount_minor: 7500 }]);
    expect(await readByToken(w, token)).toMatchObject({ status: 'PENDING', can_confirm: true, payment_changed_since: false });

    await asUser(w.ownerId, (c) => c.query('select public.record_refund($1, 2000::bigint, $2::timestamptz, null, $3)', [paymentId, '2026-06-12T10:00:00Z', randomUUID()]));

    const after = await readByToken(w, token);
    expect(after).toMatchObject({ status: 'REVOKED', can_confirm: false, payment_changed_since: true });
    const before = await money(w.workspaceId);
    await expect(sign(w, token)).rejects.toThrow(/request_revoked|payment_changed/);
    await expect(signInApp(w, paymentId)).rejects.toThrow(/request_not_found|request_revoked|payment_changed/);
    expect(await money(w.workspaceId)).toEqual(before);
    const confirmations = await asService((c) => c.query('select count(*)::int as n from public.payment_confirmations'));
    expect(confirmations.rows[0]!.n).toBe(0);
  });

  it('refund that reverses a week → same: revoked, changed, refused', async () => {
    const { w, a } = await world();
    const { paymentId, token } = await recordAndAsk(w, 7500, [{ billing_period_id: a, amount_minor: 7500 }]);
    await asUser(w.ownerId, (c) => c.query('select public.record_refund($1, 7500::bigint, $2::timestamptz, $3, $4)', [paymentId, '2026-06-12T10:00:00Z', 'Devuelto', randomUUID()]));
    const after = await readByToken(w, token);
    expect(after).toMatchObject({ status: 'REVOKED', payment_changed_since: true });
    await expect(sign(w, token)).rejects.toThrow(/request_revoked|payment_changed/);
  });

  it('reallocation → revoked, changed, refused', async () => {
    const { w, a, b } = await world();
    const { paymentId, token } = await recordAndAsk(w, 7500, [{ billing_period_id: a, amount_minor: 7500 }]);
    await asUser(w.ownerId, (c) => c.query('select public.reallocate_payment($1, $2::jsonb, null)', [paymentId, JSON.stringify([{ billing_period_id: b, amount_minor: 7500 }])]));
    expect(await readByToken(w, token)).toMatchObject({ status: 'REVOKED', payment_changed_since: true });
    await expect(sign(w, token)).rejects.toThrow(/request_revoked|payment_changed/);
  });

  it('void → revoked, changed, refused', async () => {
    const { w, a } = await world();
    const { paymentId, token } = await recordAndAsk(w, 7500, [{ billing_period_id: a, amount_minor: 7500 }]);
    await asUser(w.ownerId, (c) => c.query('select public.void_payment($1, null, $2)', [paymentId, randomUUID()]));
    expect(await readByToken(w, token)).toMatchObject({ status: 'REVOKED', payment_changed_since: true });
    await expect(sign(w, token)).rejects.toThrow(/request_revoked|payment_changed|payment_voided/);
  });

  it('defence in depth: a request left PENDING by hand is still refused once the money differs', async () => {
    const { w, a } = await world();
    const { paymentId, token } = await recordAndAsk(w, 10000, [{ billing_period_id: a, amount_minor: 7500 }]);
    await asUser(w.ownerId, (c) => c.query('select public.record_refund($1, 1000::bigint, $2::timestamptz, null, $3)', [paymentId, '2026-06-12T10:00:00Z', randomUUID()]));
    // Simulate a writer that forgot to revoke (or a row restored from an old backup).
    await asService((c) => c.query('update public.payment_confirmation_requests set revoked_at = null, revoked_by = null, revoke_reason = null where payment_id = $1', [paymentId]));
    expect(await readByToken(w, token)).toMatchObject({ status: 'PENDING', can_confirm: false, payment_changed_since: true });
    await expect(sign(w, token)).rejects.toThrow(/payment_changed/);
    await expect(signInApp(w, paymentId)).rejects.toThrow(/payment_changed/);
  });

  it('an untouched request still works, and the signature changes no money', async () => {
    const { w, a } = await world();
    const { token } = await recordAndAsk(w, 7500, [{ billing_period_id: a, amount_minor: 7500 }]);
    const before = await money(w.workspaceId);
    await sign(w, token);
    expect(await readByToken(w, token)).toMatchObject({ status: 'CONFIRMED', payment_changed_since: false });
    expect(await money(w.workspaceId)).toEqual(before);
  });
});
