import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { accountBalance, ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

async function recordPayment(world: World, amount: number, paidAt = '2026-06-09T10:00:00Z') {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ result: { payment_id: string } }>(
      'select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, null, null) as result',
      [world.agreementId, amount, paidAt, world.methods.paypal, world.accounts.paypal],
    );
    return rows[0]!.result.payment_id;
  });
}

async function requestConfirmation(world: World, paymentId: string, token: string, days = 14) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ result: { request_id: string; weeks: number; allocated_minor: number } }>(
      'select public.request_payment_confirmation($1, null, $2, $3) as result',
      [paymentId, token, days],
    );
    return rows[0]!.result;
  });
}

async function confirm(world: World, token: string, userId = world.clientId) {
  const signature = await signatureTicket(world, userId);
  return asUser(userId, async (client) => {
    const { rows } = await client.query<{ result: { confirmation_id: string } }>(
      `select public.confirm_payment_request($1, $2) as result`,
      [token, signature.ticketId],
    );
    return rows[0]!.result;
  });
}

async function readByToken(token: string, userId: string) {
  return asUser(userId, async (client) => {
    const { rows } = await client.query<{ result: Record<string, unknown> }>(
      'select public.confirmation_request_by_token($1) as result',
      [token],
    );
    return rows[0]!.result;
  });
}

describe('payment confirmations', () => {
  let world: World;
  let paymentId: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
    paymentId = await recordPayment(world, 15000); // covers two weeks
  });

  it('an extra on a payment of a closed month is refused in words the CLIENT can act on (0063)', async () => {
    const token = newToken();
    await requestConfirmation(world, paymentId, token);
    await asUser(world.ownerId, (c) => c.query("select public.close_month($1, '2026-06-01'::date, null)", [world.workspaceId]));

    const signature = await signatureTicket(world, world.clientId);
    const withExtra = asUser(world.clientId, (c) =>
      c.query('select public.confirm_payment_request($1, $2, 1000::bigint)', [token, signature.ticketId]),
    );
    await expect(withExtra).rejects.toThrow(/extra_month_closed\|.*Puedes firmar sin extra/);
    await expect(withExtra).rejects.not.toThrow(/Reábrelo/);

    // Nothing was booked, and signing without the extra still works.
    const extras = await asService(async (c) =>
      (await c.query<{ n: number }>("select count(*)::int as n from public.finance_transactions where payment_id = $1 and mirror_part = 'EXTRA'", [paymentId])).rows[0]!.n,
    );
    expect(extras).toBe(0);
    await expect(confirm(world, token)).resolves.toMatchObject({ confirmation_id: expect.any(String) });
  });

  it('freezes a snapshot of the payment and its weeks', async () => {
    const token = newToken();
    const request = await requestConfirmation(world, paymentId, token);

    expect(request.weeks).toBe(2);
    expect(Number(request.allocated_minor)).toBe(15000);

    const stored = await asService((client) =>
      client.query<{ payment_amount_minor: string; payment_method_display: string }>(
        'select payment_amount_minor, payment_method_display from public.payment_confirmation_requests where id = $1',
        [request.request_id],
      ),
    );
    expect(stored.rows[0]).toMatchObject({ payment_amount_minor: '15000', payment_method_display: 'PayPal' });

    const lines = await asService((client) =>
      client.query<{ allocated_amount_minor: string; period_amount_due_minor: string }>(
        'select allocated_amount_minor, period_amount_due_minor from public.payment_confirmation_request_lines where request_id = $1 order by position',
        [request.request_id],
      ),
    );
    expect(lines.rows.map((row) => Number(row.allocated_amount_minor))).toEqual([7500, 7500]);
  });

  it('stores only the hash of the token, never the token (§4)', async () => {
    const token = newToken();
    await requestConfirmation(world, paymentId, token);

    const stored = await asService((client) =>
      client.query<{ hex: string }>(`select encode(token_hash, 'hex') as hex from public.payment_confirmation_requests`),
    );
    expect(stored.rows[0]!.hex).toHaveLength(64);
    expect(stored.rows[0]!.hex).not.toContain(token);
  });

  it('lets the CLIENT confirm once, and records what they accepted', async () => {
    const token = newToken();
    const request = await requestConfirmation(world, paymentId, token);

    const result = await confirm(world, token);
    expect(result.confirmation_id).toBeTruthy();

    const stored = await asService((client) =>
      client.query<{ statement_version: string; statement_text: string; client_user_id: string }>(
        'select statement_version, statement_text, client_user_id from public.payment_confirmations where request_id = $1',
        [request.request_id],
      ),
    );
    expect(stored.rows[0]!.client_user_id).toBe(world.clientId);
    // v2 (0030) names the amount, the method, the date and the weeks, so a
    // signature says what was agreed rather than merely that something was.
    expect(stored.rows[0]!.statement_version).toBe('v3');
    expect(stored.rows[0]!.statement_text).toMatch(/mediante PayPal/);
    expect(stored.rows[0]!.statement_text).toMatch(/150,00/);
  });

  it('refuses a second confirmation of the same request (§18)', async () => {
    const token = newToken();
    await requestConfirmation(world, paymentId, token);
    await confirm(world, token);

    await expect(confirm(world, token)).rejects.toThrow(/already_confirmed/);

    const count = await asService((client) =>
      client.query<{ count: string }>('select count(*)::text from public.payment_confirmations'),
    );
    expect(count.rows[0]!.count).toBe('1');
  });

  it('refuses a revoked request', async () => {
    const token = newToken();
    const request = await requestConfirmation(world, paymentId, token);

    await asUser(world.ownerId, (client) =>
      client.query('select public.revoke_payment_confirmation($1, $2)', [request.request_id, 'Datos mal']),
    );

    await expect(confirm(world, token)).rejects.toThrow(/request_revoked/);
  });

  it('refuses an expired request', async () => {
    const token = newToken();
    // The deadline is part of the frozen snapshot and cannot be edited after
    // the fact, so the request is created already past.
    await requestConfirmation(world, paymentId, token, -1);

    await expect(confirm(world, token)).rejects.toThrow(/request_expired/);

    const view = await readByToken(token, world.clientId);
    expect(view['status']).toBe('EXPIRED');
  });

  it('refuses anyone who is not the named CLIENT (§6)', async () => {
    const token = newToken();
    await requestConfirmation(world, paymentId, token);

    // The OWNER may look, but may not sign on their client's behalf (§36).
    const ownerView = await readByToken(token, world.ownerId);
    expect(ownerView['found']).toBe(true);
    expect(ownerView['can_confirm']).toBe(false);
    expect(ownerView['is_owner_view']).toBe(true);

    await expect(confirm(world, token, world.ownerId)).rejects.toThrow(/not_your_confirmation/);
  });

  it('tells a holder of a wrong token nothing at all', async () => {
    await requestConfirmation(world, paymentId, newToken());
    const view = await readByToken(newToken(), world.clientId);
    expect(view).toEqual({ found: false });
  });

  it('keeps one open request per payment, and allows another after revoking', async () => {
    const first = newToken();
    const request = await requestConfirmation(world, paymentId, first);

    await expect(requestConfirmation(world, paymentId, newToken())).rejects.toThrow(/request_already_open/);

    await asUser(world.ownerId, (client) =>
      client.query('select public.revoke_payment_confirmation($1, null)', [request.request_id]),
    );

    await expect(requestConfirmation(world, paymentId, newToken())).resolves.toMatchObject({ weeks: 2 });
  });

  it('never lets the snapshot be edited (§8)', async () => {
    const token = newToken();
    const request = await requestConfirmation(world, paymentId, token);

    await asService(async (client) => {
      await expect(
        client.query('update public.payment_confirmation_requests set payment_amount_minor = 999 where id = $1', [
          request.request_id,
        ]),
      ).rejects.toThrow(/confirmation_immutable/);
    });

    await asService(async (client) => {
      await expect(
        client.query('update public.payment_confirmation_request_lines set allocated_amount_minor = 1'),
      ).rejects.toThrow(/confirmation_immutable/);
    });
  });

  it('never lets a confirmation be edited or deleted', async () => {
    const token = newToken();
    await requestConfirmation(world, paymentId, token);
    await confirm(world, token);

    await asService(async (client) => {
      await expect(client.query("update public.payment_confirmations set statement_version = 'v2'")).rejects.toThrow(
        /confirmation_immutable/,
      );
    });
    await asService(async (client) => {
      await expect(client.query('delete from public.payment_confirmations')).rejects.toThrow(
        /confirmation_immutable/,
      );
    });
  });

  it('keeps what was confirmed even when the payment changes afterwards (§25)', async () => {
    const token = newToken();
    const request = await requestConfirmation(world, paymentId, token);
    await confirm(world, token);

    await asUser(world.ownerId, (client) =>
      client.query('select public.record_refund($1, 7500::bigint, $2::timestamptz, $3, null)', [
        paymentId,
        '2026-06-20T10:00:00Z',
        'Semana duplicada',
      ]),
    );

    const stored = await asService((client) =>
      client.query<{ payment_amount_minor: string }>(
        'select payment_amount_minor from public.payment_confirmation_requests where id = $1',
        [request.request_id],
      ),
    );
    expect(Number(stored.rows[0]!.payment_amount_minor)).toBe(15000);

    // And the app can say so out loud.
    const view = await readByToken(token, world.clientId);
    expect(view['status']).toBe('CONFIRMED');
    expect(view['payment_changed_since']).toBe(true);
  });

  it('changes no money at all (§1, §29, §50)', async () => {
    const before = await asUser(world.ownerId, async (client) => {
      const balance = await accountBalance(world, world.accounts.paypal);
      const periods = await listPeriods(world);
      const allocations = await client.query<{ count: string }>(
        'select count(*)::text from public.payment_allocations',
      );
      const entries = await client.query<{ count: string }>('select count(*)::text from public.finance_entries');
      const lots = await client.query<{ count: string }>('select count(*)::text from public.funding_lots');
      return {
        balance,
        periods: periods.map((p) => [p.status, p.allocated_minor]),
        allocations: allocations.rows[0]!.count,
        entries: entries.rows[0]!.count,
        lots: lots.rows[0]!.count,
      };
    });

    const token = newToken();
    await requestConfirmation(world, paymentId, token);
    await confirm(world, token);

    const after = await asUser(world.ownerId, async (client) => {
      const balance = await accountBalance(world, world.accounts.paypal);
      const periods = await listPeriods(world);
      const allocations = await client.query<{ count: string }>(
        'select count(*)::text from public.payment_allocations',
      );
      const entries = await client.query<{ count: string }>('select count(*)::text from public.finance_entries');
      const lots = await client.query<{ count: string }>('select count(*)::text from public.funding_lots');
      return {
        balance,
        periods: periods.map((p) => [p.status, p.allocated_minor]),
        allocations: allocations.rows[0]!.count,
        entries: entries.rows[0]!.count,
        lots: lots.rows[0]!.count,
      };
    });

    expect(after).toEqual(before);
  });

  it('writes the audit trail and notifies both sides (§30, §31)', async () => {
    const token = newToken();
    const request = await requestConfirmation(world, paymentId, token);
    await confirm(world, token);
    await asUser(world.ownerId, async (client) => {
      // A second request is refused while one is open, so revoke to log that
      // too. Until 0030 this silently failed — revoking a signed request was
      // refused outright, which is why the `.catch` used to be here and why the
      // trail was one event short.
      await client.query('select public.revoke_payment_confirmation($1, null)', [request.request_id]);
    });

    const events = await asUser(world.ownerId, (client) =>
      client.query<{ event_type: string }>(
        `select event_type from public.audit_events where event_type like 'payment_confirmation.%' order by created_at`,
      ),
    );
    expect(events.rows.map((row) => row.event_type)).toEqual([
      'payment_confirmation.requested',
      'payment_confirmation.confirmed',
      'payment_confirmation.revoked',
    ]);

    const clientInbox = await asUser(world.clientId, (client) =>
      client.query<{ type: string }>(
        `select type::text as type from public.notifications where type = 'PAYMENT_CONFIRMATION_REQUESTED'`,
      ),
    );
    expect(clientInbox.rows).toHaveLength(1);

    const ownerInbox = await asUser(world.ownerId, (client) =>
      client.query<{ type: string }>(
        `select type::text as type from public.notifications where type = 'PAYMENT_CONFIRMED'`,
      ),
    );
    expect(ownerInbox.rows).toHaveLength(1);
  });

  it('confirms a partial payment without claiming the week is settled (§28)', async () => {
    const fresh = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(fresh, '2026-06-24');
    const partialPayment = await recordPayment(fresh, 5000);

    const token = newToken();
    const request = await requestConfirmation(fresh, partialPayment, token);
    expect(request.weeks).toBe(1);
    expect(Number(request.allocated_minor)).toBe(5000);

    const line = await asService((client) =>
      client.query<{ allocated_amount_minor: string; period_amount_due_minor: string }>(
        'select allocated_amount_minor, period_amount_due_minor from public.payment_confirmation_request_lines where request_id = $1',
        [request.request_id],
      ),
    );
    expect(line.rows[0]).toEqual({ allocated_amount_minor: '5000', period_amount_due_minor: '7500' });

    await confirm(fresh, token);

    // The week is still only partly paid: the acknowledgement changed nothing.
    const periods = await listPeriods(fresh);
    expect(periods[0]!.status).toBe('PARTIAL');
  });

  it('refuses a request for a payment with nothing allocated', async () => {
    const fresh = await setupWorld({ startsOn: '2026-06-01', withClient: true });
    await ensurePeriods(fresh, '2026-06-24');

    const unallocated = await asUser(fresh.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { payment_id: string } }>(
        `select public.record_payment($1, 5000::bigint, $2::timestamptz, $3, $4, null, null, '[]'::jsonb, null) as result`,
        [fresh.agreementId, '2026-06-09T10:00:00Z', fresh.methods.paypal, fresh.accounts.paypal],
      );
      return rows[0]!.result.payment_id;
    });

    await expect(requestConfirmation(fresh, unallocated, newToken())).rejects.toThrow(/nothing_to_confirm/);
  });
});
