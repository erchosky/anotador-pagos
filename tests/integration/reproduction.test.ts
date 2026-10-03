import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * Moves a request's deadline into the past, the way a fortnight would.
 *
 * The snapshot guard refuses to let anyone edit `expires_at` — that is the
 * point of it — so the trigger is lifted for exactly this one statement. No
 * production path does this, and no test asserts anything about the lifting.
 */
async function expire(requestId: string): Promise<void> {
  await asService(async (client) => {
    await client.query('alter table public.payment_confirmation_requests disable trigger payment_confirmation_requests_snapshot');
    try {
      await client.query(
        `update public.payment_confirmation_requests set expires_at = now() - interval '1 day' where id = $1`,
        [requestId],
      );
    } finally {
      await client.query('alter table public.payment_confirmation_requests enable trigger payment_confirmation_requests_snapshot');
    }
  });
}

/**
 * The bugs, before they were bugs on paper.
 *
 * Every assertion here failed against the code as it stood at the start of this
 * iteration, and the descriptions say what actually happened rather than what
 * the documentation claimed. Keeping them in one file makes it cheap to ask,
 * later, whether a refactor quietly brought one of them back.
 */

async function recordPayment(world: World, amountMinor: number, paidAt = '2026-06-05T10:00:00Z'): Promise<string> {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ result: { payment_id: string } }>(
      'select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, null, null) as result',
      [world.agreementId, amountMinor, paidAt, world.methods.paypal, world.accounts.paypal],
    );
    return rows[0]!.result.payment_id;
  });
}

async function requestConfirmation(world: World, paymentId: string, token: string, days = 14) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ result: { request_id: string } }>(
      'select public.request_payment_confirmation($1, null, $2, $3) as result',
      [paymentId, token, days],
    );
    return rows[0]!.result.request_id;
  });
}

describe('an expired confirmation request', () => {
  let world: World;
  let paymentId: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');
    paymentId = await recordPayment(world, 7500);
  });

  it('does not block a new one (was: blocked for ever)', async () => {
    const first = await requestConfirmation(world, paymentId, 'a'.repeat(40));

    await expire(first);

    const status = await asService(async (client) => {
      const { rows } = await client.query<{ status: string }>(
        `select app.confirmation_status(revoked_at, null, expires_at)::text as status
           from public.payment_confirmation_requests where id = $1`,
        [first],
      );
      return rows[0]!.status;
    });
    expect(status).toBe('EXPIRED');

    // Before the fix this raised `request_already_open`: both the guard and the
    // unique index looked only at `revoked_at`, so a request nobody could
    // answer any more still owned the payment.
    const second = await requestConfirmation(world, paymentId, 'b'.repeat(40));
    expect(second).not.toBe(first);

    // The expired one is closed rather than left ambiguous, and exactly one
    // request is actually live.
    const live = await asService(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `select id from public.payment_confirmation_requests
          where payment_id = $1 and revoked_at is null and expires_at >= now()`,
        [paymentId],
      );
      return rows.map((row) => row.id);
    });
    expect(live).toEqual([second]);
  });

  it('is still refused when it is live, not merely unanswered', async () => {
    await requestConfirmation(world, paymentId, 'c'.repeat(40));
    await expect(requestConfirmation(world, paymentId, 'd'.repeat(40))).rejects.toThrow(/solicitud activa/);
  });

  it('keeps the history of every request the payment ever had', async () => {
    const first = await requestConfirmation(world, paymentId, 'e'.repeat(40));
    await expire(first);
    await requestConfirmation(world, paymentId, 'f'.repeat(40));

    const count = await asService(async (client) => {
      const { rows } = await client.query<{ n: string }>(
        'select count(*) n from public.payment_confirmation_requests where payment_id = $1',
        [paymentId],
      );
      return Number(rows[0]!.n);
    });
    expect(count).toBe(2);
  });
});

describe('a signed confirmation', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');
  });

  it('says which method was used, in the words the CLIENT signed', async () => {
    const paymentId = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { payment_id: string } }>(
        'select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, null, null, null) as result',
        [world.agreementId, '2026-06-05T10:00:00Z', world.methods.cash, world.accounts.cash],
      );
      return rows[0]!.result.payment_id;
    });

    const request = await requestConfirmation(world, paymentId, 'g'.repeat(40));

    const statement = await asService(async (client) => {
      const { rows } = await client.query<{ statement_text: string; statement_version: string }>(
        'select statement_text, statement_version from public.payment_confirmation_requests where id = $1',
        [request],
      );
      return rows[0]!;
    });

    // Was: one fixed sentence for every payment, which said nothing about
    // having handed over cash or having sent money through PayPal.
    expect(statement.statement_text).toMatch(/efectivo/i);
    expect(statement.statement_text).toMatch(/75,00/);
  });
});
