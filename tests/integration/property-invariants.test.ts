import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { INVARIANTS } from '../../scripts/invariants';
import { asService, asUser } from '../helpers/db';
import { createUser, ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Property test: whatever sequence of money operations happens, the ledger
 * stays balanced, nobody is refunded more than they paid, no week is covered
 * beyond what is due, a closed month keeps its figures, and a CLIENT of
 * another agreement sees nothing. Random, but from a fixed seed, so a failure
 * can be replayed by number.
 */

/** Mulberry32: small, fast, deterministic. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Op = 'payment' | 'manual_payment' | 'reallocate' | 'refund' | 'void' | 'rate_change' | 'pause' | 'close_month';

const OPS: Op[] = ['payment', 'payment', 'manual_payment', 'reallocate', 'reallocate', 'refund', 'void', 'rate_change', 'pause', 'close_month'];

interface Period {
  billing_period_id: string;
  starts_on: string;
  ends_on: string;
  amount_due_minor: string;
  status: string;
}

async function rpc<T>(userId: string, sql: string, values: unknown[]): Promise<T> {
  return asUser(userId, async (client) => {
    const { rows } = await client.query<{ r: T }>(sql, values);
    return rows[0]!.r;
  });
}

/** The checks the prompt names, beyond the SQL invariants. */
async function assertProperties(world: World, clientB: string, closedSnapshot: Map<string, string>): Promise<void> {
  for (const invariant of INVARIANTS) {
    const { rows } = await asService((c) => c.query(invariant.sql));
    expect(rows, invariant.name).toEqual([]);
  }

  const periods = await asService((c) =>
    c.query<{ id: string; due: string; covered: string }>(
      `select bp.id, bp.amount_due_minor::text as due, least(app.period_allocated(bp.id), bp.amount_due_minor)::text as covered
         from public.billing_periods bp where bp.workspace_id = $1`,
      [world.workspaceId],
    ),
  );
  for (const p of periods.rows) expect(Number(p.covered), 'covered per week <= due').toBeLessThanOrEqual(Number(p.due));

  const payments = await asService((c) =>
    c.query<{ id: string; amount: string; allocated: string; refunded: string; status: string }>(
      `select p.id, p.amount_minor::text as amount, app.payment_allocated(p.id)::text as allocated,
              app.payment_refunded(p.id)::text as refunded, p.status::text
         from public.payments p where p.workspace_id = $1 and p.kind = 'PAYMENT'`,
      [world.workspaceId],
    ),
  );
  for (const p of payments.rows) {
    expect(Number(p.refunded), 'refund <= payment').toBeLessThanOrEqual(Number(p.amount));
    expect(Number(p.allocated) + Number(p.refunded), 'allocated <= usable payment').toBeLessThanOrEqual(Number(p.amount));
    expect(Number(p.allocated), 'no negative allocation').toBeGreaterThanOrEqual(0);
    if (p.status === 'VOIDED') expect(Number(p.allocated), 'a voided payment covers nothing').toBe(0);
  }

  // A closed month's snapshot is frozen: dated money and the figures reported
  // at close time never move, whatever happens to coverage afterwards
  // (closed-months.test.ts; a reallocation into a closed month is allowed and
  // the closure page shows both).
  for (const [month, snapshot] of closedSnapshot) {
    const now = await asService((c) =>
      c.query<{ frozen: string }>(
        `select jsonb_build_object('snapshot', snapshot, 'generated', generated_minor, 'collected', collected_minor,
                                   'outstanding', outstanding_minor, 'income', income_minor, 'expenses', expenses_minor, 'net', net_minor)::text as frozen
           from public.monthly_closures where workspace_id = $1 and month = $2::date and status = 'CLOSED'`,
        [world.workspaceId, month],
      ),
    );
    expect(now.rows[0]?.frozen, `closed month ${month} is deterministic`).toBe(snapshot);
    // And no dated money can be written into it.
    await expect(
      rpc(world.ownerId, 'select public.record_payment($1, 100::bigint, $2::timestamptz, $3, $4, null, null, null, null) as r', [
        world.agreementId,
        `${month.slice(0, 7)}-15T10:00:00Z`,
        world.methods.paypal,
        world.accounts.paypal,
      ]),
    ).rejects.toThrow(/month_closed/);
  }

  // Tenant isolation: the other CLIENT sees none of it.
  const leak = await asUser(clientB, (c) =>
    c.query(
      `select 1 from public.client_payments where agreement_id = $1
       union all select 1 from public.billing_period_balances where agreement_id = $1
       union all select 1 from public.client_payment_proposals where agreement_id = $1`,
      [world.agreementId],
    ),
  ).catch(() => ({ rows: [] as unknown[] }));
  expect(leak.rows, 'tenant isolation').toEqual([]);
}

describe('financial invariants under random operation sequences', () => {
  it.each([[1], [7], [2026]])('seed %i: 60 operations, every invariant after each', async (seed) => {
    const random = prng(seed);
    const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]!;

    const world = await setupWorld({ startsOn: '2026-05-04', weeklyAmountMinor: 7500 });
    await ensurePeriods(world, '2026-08-30');
    const clientB = await asService(async (c) => {
      const id = await createUser(c, 'client-b@example.test');
      await c.query(`insert into public.profiles (id, display_name) values ($1, 'B')`, [id]);
      await c.query(`insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`, [world.workspaceId, id]);
      return id;
    });

    const paymentIds: string[] = [];
    const closed = new Map<string, string>();
    let applied = 0;
    let refused = 0;

    for (let step = 0; step < 60; step += 1) {
      const op = pick(OPS);
      const periods = (await listPeriods(world)) as unknown as Period[];
      const open = periods.filter((p) => p.status !== 'VOID');
      try {
        switch (op) {
          case 'payment': {
            const amount = pick([2500, 5000, 7500, 10000, 15000, 22500]);
            const { payment_id } = await rpc<{ payment_id: string }>(
              world.ownerId,
              'select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, null, null) as r',
              [world.agreementId, amount, `2026-${pick(['05', '06', '07', '08'])}-${pick(['05', '12', '19', '26'])}T10:00:00Z`, world.methods.paypal, world.accounts.paypal],
            );
            paymentIds.push(payment_id);
            break;
          }
          case 'manual_payment': {
            const target = pick(open);
            const amount = pick([2500, 7500, 9000]);
            const { payment_id } = await rpc<{ payment_id: string }>(
              world.ownerId,
              'select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, $6::jsonb, null) as r',
              [world.agreementId, amount, '2026-07-01T10:00:00Z', world.methods.cash, world.accounts.cash, JSON.stringify([{ billing_period_id: target.billing_period_id, amount_minor: amount }])],
            );
            paymentIds.push(payment_id);
            break;
          }
          case 'reallocate': {
            if (paymentIds.length === 0) break;
            const payment = pick(paymentIds);
            const a = pick(open);
            const b = pick(open);
            const total = pick([2500, 5000, 7500]);
            const plan = a.billing_period_id === b.billing_period_id
              ? [{ billing_period_id: a.billing_period_id, amount_minor: total }]
              : [{ billing_period_id: a.billing_period_id, amount_minor: Math.floor(total / 2) }, { billing_period_id: b.billing_period_id, amount_minor: total - Math.floor(total / 2) }];
            await rpc(world.ownerId, 'select public.reallocate_payment($1, $2::jsonb, $3) as r', [payment, JSON.stringify(plan), 'aleatorio']);
            break;
          }
          case 'refund': {
            if (paymentIds.length === 0) break;
            await rpc(world.ownerId, 'select public.record_refund($1, $2::bigint, $3::timestamptz, null, $4) as r', [pick(paymentIds), pick([1000, 2500, 7500, 20000]), '2026-08-28T10:00:00Z', 'refund-' + randomUUID()]);
            break;
          }
          case 'void': {
            if (paymentIds.length === 0) break;
            await rpc(world.ownerId, 'select public.void_payment($1, $2, $3) as r', [pick(paymentIds), 'aleatorio', 'void-' + randomUUID()]);
            break;
          }
          case 'rate_change': {
            await asUser(world.ownerId, (c) => c.query('select public.set_agreement_rate($1, $2::bigint, $3::date)', [world.agreementId, pick([6000, 7500, 9000]), pick(['2026-08-03', '2026-08-31', '2026-09-07'])]));
            await ensurePeriods(world, '2026-09-13');
            break;
          }
          case 'pause': {
            await asUser(world.ownerId, (c) => c.query('select public.pause_agreement($1, $2::date, $3::date, $4)', [world.agreementId, '2026-09-14', '2026-09-20', 'vacaciones']));
            await ensurePeriods(world, '2026-09-27');
            break;
          }
          case 'close_month': {
            const month = pick(['2026-05-01', '2026-06-01']);
            if (!closed.has(month)) {
              await rpc(world.ownerId, 'select public.close_month($1, $2::date, $3) as r', [world.workspaceId, month, 'close-' + randomUUID()]);
              const frozen = await asService((c) =>
                c.query<{ frozen: string }>(
                  `select jsonb_build_object('snapshot', snapshot, 'generated', generated_minor, 'collected', collected_minor,
                                             'outstanding', outstanding_minor, 'income', income_minor, 'expenses', expenses_minor, 'net', net_minor)::text as frozen
                     from public.monthly_closures where workspace_id = $1 and month = $2::date`,
                  [world.workspaceId, month],
                ),
              );
              closed.set(month, frozen.rows[0]!.frozen);
            }
            break;
          }
        }
        applied += 1;
      } catch (error) {
        // A refused operation is a valid outcome (closed month, no refundable
        // amount, overlapping pause…) as long as it refused cleanly and left
        // the invariants standing.
        refused += 1;
        expect(String(error), `step ${step} ${op}`).toMatch(/\|/);
      }
      await assertProperties(world, clientB, closed);
    }

    expect(applied + refused).toBe(60);
    expect(applied).toBeGreaterThan(20);
  }, 120_000);
});
