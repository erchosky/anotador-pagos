import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser, getPool } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * What a signature means over time.
 *
 * A confirmation belongs to the numbers it was shown, and to no others. These
 * assert the three ways that can go wrong: a request that outlives its own
 * deadline, a second request racing the first, and a payment that changes after
 * somebody signed for it.
 */

async function expire(requestId: string): Promise<void> {
  await asService(async (client) => {
    await client.query(
      'alter table public.payment_confirmation_requests disable trigger payment_confirmation_requests_snapshot',
    );
    try {
      await client.query(
        `update public.payment_confirmation_requests set expires_at = now() - interval '1 day' where id = $1`,
        [requestId],
      );
    } finally {
      await client.query(
        'alter table public.payment_confirmation_requests enable trigger payment_confirmation_requests_snapshot',
      );
    }
  });
}

describe('the confirmation lifecycle', () => {
  let world: World;
  let paymentId: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');

    paymentId = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { payment_id: string } }>(
        'select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, null, null, null) as result',
        [world.agreementId, '2026-06-05T10:00:00Z', world.methods.cash, world.accounts.cash],
      );
      return rows[0]!.result.payment_id;
    });
  });

  async function request(token: string): Promise<string> {
    return asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { request_id: string } }>(
        'select public.request_payment_confirmation($1, null, $2, 14) as result',
        [paymentId, token],
      );
      return rows[0]!.result.request_id;
    });
  }

  async function sign(_requestId: string): Promise<string> {
    const signature = await signatureTicket(world, world.clientId);
    return asUser(world.clientId, async (client) => {
      const { rows } = await client.query<{ result: { confirmation_id: string } }>(
        'select public.confirm_payment_for_payment($1, $2) as result',
        [paymentId, signature.ticketId],
      );
      return rows[0]!.result.confirmation_id;
    });
  }

  it('expired → a new request succeeds', async () => {
    const first = await request('a'.repeat(40));
    await expire(first);
    const second = await request('b'.repeat(40));
    expect(second).not.toBe(first);
  });

  it('closes the expired one rather than leaving two unanswered', async () => {
    const first = await request('c'.repeat(40));
    await expire(first);
    await request('d'.repeat(40));

    const open = await asService(async (client) => {
      const { rows } = await client.query<{ n: string }>(
        'select count(*) n from public.payment_confirmation_requests where payment_id = $1 and revoked_at is null',
        [paymentId],
      );
      return Number(rows[0]!.n);
    });
    expect(open).toBe(1);
  });

  it('says why the expired one was closed', async () => {
    const first = await request('e'.repeat(40));
    await expire(first);
    await request('f'.repeat(40));

    const reason = await asService(async (client) => {
      const { rows } = await client.query<{ revoke_reason: string | null }>(
        'select revoke_reason from public.payment_confirmation_requests where id = $1',
        [first],
      );
      return rows[0]!.revoke_reason;
    });
    expect(reason).toBe('Caducada sin respuesta');
  });

  it('lets two simultaneous requests produce exactly one live request', async () => {
    // Two connections, two transactions, no coordination between them — the
    // shape of two OWNER tabs, or one impatient double click.
    const a = await getPool().connect();
    const b = await getPool().connect();

    async function begin(client: typeof a) {
      await client.query('begin');
      // The loser must fail rather than wait for a transaction the test has
      // not committed yet; without this the two simply block each other.
      await client.query("set local lock_timeout = '2s'");
      await client.query("select set_config('role', 'authenticated', true)");
      await client.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: world.ownerId, role: 'authenticated' }),
      ]);
    }

    try {
      await begin(a);
      await begin(b);

      const results = await Promise.allSettled([
        a.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, 'g'.repeat(40)]),
        b.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, 'h'.repeat(40)]),
      ]);

      // Exactly one gets through: the other either waits out the lock or finds
      // the unique index already taken.
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);

      for (const [index, client] of [a, b].entries()) {
        await client.query(results[index]!.status === 'fulfilled' ? 'commit' : 'rollback').catch(() => undefined);
      }
    } finally {
      a.release();
      b.release();
    }

    const live = await asService(async (client) => {
      const { rows } = await client.query<{ n: string }>(
        'select count(*) n from public.payment_confirmation_requests where payment_id = $1 and revoked_at is null',
        [paymentId],
      );
      return Number(rows[0]!.n);
    });
    expect(live).toBe(1);
  });

  it('signs once, however many times the button is pressed', async () => {
    const requestId = await request('i'.repeat(40));
    await sign(requestId);

    await expect(sign(requestId)).rejects.toThrow(/ya estaba confirmado/);

    const signatures = await asService(async (client) => {
      const { rows } = await client.query<{ n: string }>(
        'select count(*) n from public.payment_confirmations where payment_id = $1',
        [paymentId],
      );
      return Number(rows[0]!.n);
    });
    expect(signatures).toBe(1);
  });

  it('refuses a second request while the first is signed and standing', async () => {
    const requestId = await request('j'.repeat(40));
    await sign(requestId);

    await expect(request('k'.repeat(40))).rejects.toThrow(/solicitud activa/);
  });

  it('needs the old confirmation revoked before a new one can be asked for', async () => {
    const requestId = await request('l'.repeat(40));
    await sign(requestId);

    await asUser(world.ownerId, (client) =>
      client.query('select public.revoke_payment_confirmation($1, $2)', [requestId, 'Importe corregido']),
    );

    const second = await request('m'.repeat(40));
    expect(second).not.toBe(requestId);

    // The old signature is kept, word for word, and stops speaking for the
    // payment as it now stands.
    const history = await asService(async (client) => {
      const { rows } = await client.query<{ statement_text: string; revoked_at: string | null }>(
        `select c.statement_text, r.revoked_at
           from public.payment_confirmations c
           join public.payment_confirmation_requests r on r.id = c.request_id
          where c.payment_id = $1`,
        [paymentId],
      );
      return rows;
    });

    expect(history).toHaveLength(1);
    expect(history[0]!.statement_text).toMatch(/en efectivo/);
    expect(history[0]!.revoked_at).not.toBeNull();
  });

  it('never rewrites a signature, even from the OWNER', async () => {
    const requestId = await request('n'.repeat(40));
    await sign(requestId);

    // Two locks, one behind the other: the OWNER's session has no UPDATE on
    // the table at all (permission denied before any row is looked at); and if
    // a privileged path ever reached a row, the immutability trigger refuses.
    // Both are asserted, because either alone could rot.
    await expect(
      asUser(world.ownerId, (client) =>
        client.query(`update public.payment_confirmations set statement_text = 'Otra cosa' where payment_id = $1`, [paymentId]),
      ),
    ).rejects.toThrow(/permission denied/);

    await expect(
      asService((client) =>
        client.query(`update public.payment_confirmations set statement_text = 'Otra cosa' where payment_id = $1`, [
          paymentId,
        ]),
      ),
    ).rejects.toThrow(/no se puede modificar/);

    const stored = await asService(async (client) => {
      const { rows } = await client.query<{ statement_text: string }>(
        'select statement_text from public.payment_confirmations where payment_id = $1',
        [paymentId],
      );
      return rows[0]!.statement_text;
    });
    expect(stored).toMatch(/en efectivo/);
  });

  it('keeps the signature after a refund: both things happened', async () => {
    const requestId = await request('o'.repeat(40));
    await sign(requestId);

    await asUser(world.ownerId, (client) =>
      client.query('select public.record_refund($1, 2500::bigint, $2::timestamptz, $3, null)', [
        paymentId,
        '2026-06-20T10:00:00Z',
        'Devolución parcial',
      ]),
    );

    const view = await asUser(world.clientId, async (client) => {
      const { rows } = await client.query<{ confirmed_at: string | null; refunded_minor: string }>(
        'select confirmed_at, refunded_minor from public.client_payment_history where id = $1',
        [paymentId],
      );
      return rows[0]!;
    });

    expect(view.confirmed_at).not.toBeNull();
    expect(Number(view.refunded_minor)).toBe(2500);
  });
});

describe('a method and its account', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');
  });

  async function pay(methodId: string, accountId: string) {
    return asUser(world.ownerId, (client) =>
      client.query('select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, null, null, null)', [
        world.agreementId,
        '2026-06-05T10:00:00Z',
        methodId,
        accountId,
      ]),
    );
  }

  it('refuses cash into the PayPal account', async () => {
    await expect(pay(world.methods.cash, world.accounts.paypal)).rejects.toThrow(/no entra en la cuenta/);
  });

  it('refuses PayPal into the cash account', async () => {
    await expect(pay(world.methods.paypal, world.accounts.cash)).rejects.toThrow(/no entra en la cuenta/);
  });

  it('accepts each into its own', async () => {
    await expect(pay(world.methods.cash, world.accounts.cash)).resolves.toBeDefined();
    await expect(pay(world.methods.paypal, world.accounts.paypal)).resolves.toBeDefined();
  });

  it('lets a method with no declared kind go anywhere', async () => {
    // "Otro" exists precisely for the cases this rule should not govern.
    await expect(pay(world.methods.other, world.accounts.bank)).resolves.toBeDefined();
    await expect(pay(world.methods.other, world.accounts.cash)).resolves.toBeDefined();
  });

  it('sends a bank transfer to the bank account', async () => {
    await expect(pay(world.methods.bankTransfer, world.accounts.bank)).resolves.toBeDefined();
    await expect(pay(world.methods.bankTransfer, world.accounts.cash)).rejects.toThrow(/no entra en la cuenta/);
  });
});
