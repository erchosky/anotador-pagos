import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * What a shared receipt may and may not show.
 *
 * The link is handed to somebody who has no account, and may be forwarded on
 * to somebody who was never meant to have it. So the tests here are less
 * about the happy path than about the edges of it: a token that is wrong, a
 * link that was retired, a link that ran out, a reader who is the wrong
 * person, and the payload itself — which must carry the receipt and not one
 * field more.
 */

const TOKEN = 'token-de-prueba-suficientemente-largo-0123456789';
const OTHER = 'otro-token-de-prueba-igualmente-largo-9876543210';

let world: World;
let paymentId: string;
let periodId: string;

async function receipt(token: string): Promise<Record<string, unknown>> {
  return asService(async (client) => {
    const { rows } = await client.query<{ r: Record<string, unknown> }>(
      'select public.receipt_by_token($1) as r',
      [token],
    );
    return rows[0]!.r;
  });
}

beforeEach(async () => {
  world = await setupWorld({ startsOn: '2026-06-01', withClient: true });
  await ensurePeriods(world, '2026-06-24');

  ({ paymentId, periodId } = await asUser(world.ownerId, async (client) => {
    const periods = await client.query<{ id: string }>(
      'select id from public.billing_periods where workspace_id = $1 order by starts_on limit 1',
      [world.workspaceId],
    );
    const period = periods.rows[0]!.id;
    const payment = await client.query<{ r: { payment_id: string } }>(
      'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r',
      [
        world.agreementId,
        '2026-06-10T10:00:00Z',
        world.methods.cash,
        world.accounts.cash,
        JSON.stringify([{ billing_period_id: period, amount_minor: 7500 }]),
      ],
    );
    return { paymentId: payment.rows[0]!.r.payment_id, periodId: period };
  }));
});

describe('the shared receipt · who can open it', () => {
  it('opens with the token and shows the payment it belongs to', async () => {
    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, TOKEN]),
    );

    const body = await receipt(TOKEN);
    expect(body['found']).toBe(true);
    expect(Number(body['total_minor'])).toBe(7500);
    expect(body['method']).toBe('Efectivo');
    expect((body['installments'] as unknown[]).length).toBe(1);
  });

  it('answers the same nothing to a wrong, short, empty or missing token', async () => {
    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, TOKEN]),
    );

    for (const token of ['x'.repeat(48), 'corto', '', null as unknown as string]) {
      const body = await receipt(token);
      expect(body['found']).toBe(false);
      expect(body['reason']).toBe('unknown');
      // A guess must not learn whether the payment exists.
      expect(body['total_minor']).toBeUndefined();
    }
  });

  it('stops opening once the OWNER retires it', async () => {
    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, TOKEN]),
    );
    await asUser(world.ownerId, (client) =>
      client.query('select public.revoke_payment_receipt_link($1)', [paymentId]),
    );

    expect(await receipt(TOKEN)).toMatchObject({ found: false, reason: 'revoked' });
  });

  it('stops opening when it runs out', async () => {
    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, TOKEN]),
    );
    await asService((client) =>
      client.query(`update public.payment_receipt_links set expires_at = now() - interval '1 day'`),
    );

    expect(await receipt(TOKEN)).toMatchObject({ found: false, reason: 'expired' });
  });

  it('retires the previous link when a new one is generated', async () => {
    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, TOKEN]),
    );
    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, OTHER]),
    );

    // What was already sent has to stop working, or "generate a new one" is a lie.
    expect(await receipt(TOKEN)).toMatchObject({ found: false, reason: 'revoked' });
    expect(await receipt(OTHER)).toMatchObject({ found: true });
  });
});

describe('the shared receipt · what it shows', () => {
  it('carries the receipt and not one field more', async () => {
    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, TOKEN]),
    );

    const body = await receipt(TOKEN);
    expect(Object.keys(body).sort()).toEqual(
      [
        'base_minor',
        'confirmed',
        'confirmed_on',
        'currency',
        'date_precision',
        'extra_minor',
        'found',
        'installments',
        'kind',
        'method',
        'paid_at',
        'paid_on',
        'refunded_minor',
        'total_minor',
        'voided',
      ].sort(),
    );
  });

  it('never carries an identifier, a signature or an attachment', async () => {
    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, TOKEN]),
    );

    const body = JSON.stringify(await receipt(TOKEN));
    // Nothing the reader could walk to something else with.
    expect(body).not.toContain(paymentId);
    expect(body).not.toContain(periodId);
    expect(body).not.toContain(world.workspaceId);
    expect(body).not.toContain(world.agreementId);
    expect(body).not.toContain(world.clientId);
    expect(body.toLowerCase()).not.toContain('signature');
    expect(body.toLowerCase()).not.toContain('storage');
    expect(body.toLowerCase()).not.toContain('token');
  });

  it('shows only its own payment when the workspace holds several', async () => {
    const second = await asUser(world.ownerId, async (client) => {
      const payment = await client.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 3300, $2::timestamptz, $3, $4, null, null, null, null) as r',
        [world.agreementId, '2026-06-12T10:00:00Z', world.methods.cash, world.accounts.cash],
      );
      return payment.rows[0]!.r.payment_id;
    });

    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, TOKEN]),
    );
    await asUser(world.ownerId, (client) =>
      client.query('select public.create_payment_receipt_link($1, $2, 30)', [second, OTHER]),
    );

    expect(Number((await receipt(TOKEN))['total_minor'])).toBe(7500);
    expect(Number((await receipt(OTHER))['total_minor'])).toBe(3300);
  });
});

describe('the shared receipt · who can make one', () => {
  it('refuses a CLIENT who tries to create or retire a link', async () => {
    await expect(
      asUser(world.clientId, (client) =>
        client.query('select public.create_payment_receipt_link($1, $2, 30)', [paymentId, TOKEN]),
      ),
    ).rejects.toThrow(/forbidden/);

    await expect(
      asUser(world.clientId, (client) =>
        client.query('select public.revoke_payment_receipt_link($1)', [paymentId]),
      ),
    ).rejects.toThrow(/forbidden/);
  });

  it('lets the CLIENT read the receipt of their own payment without any link', async () => {
    const body = await asUser(world.clientId, async (client) => {
      const { rows } = await client.query<{ r: Record<string, unknown> }>(
        'select public.payment_receipt($1) as r',
        [paymentId],
      );
      return rows[0]!.r;
    });

    expect(body['found']).toBe(true);
    expect(Number(body['total_minor'])).toBe(7500);
  });

  it('is not callable by a session: only the server, holding the token, reaches it', async () => {
    const reachable = await asService(async (client) => {
      const { rows } = await client.query<{ anon: boolean; authenticated: boolean }>(
        `select has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as authenticated
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = 'receipt_by_token'`,
      );
      return rows[0]!;
    });

    expect(reachable.anon).toBe(false);
    expect(reachable.authenticated).toBe(false);
  });
});
