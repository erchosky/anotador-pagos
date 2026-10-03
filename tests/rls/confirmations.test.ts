import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, expectDenied } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { createUser, ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * Who may see and sign a confirmation (§36).
 *
 * The link identifies the request; the session identifies the person. These
 * assert that possession of a URL is never enough.
 */
describe('confirmation permissions', () => {
  let world: World;
  let token: string;
  let requestId: string;
  let outsiderId: string;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
    token = randomBytes(32).toString('base64url');

    const paymentId = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { payment_id: string } }>(
        'select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, null, null, null) as result',
        [world.agreementId, '2026-06-09T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );
      return rows[0]!.result.payment_id;
    });

    requestId = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { request_id: string } }>(
        'select public.request_payment_confirmation($1, null, $2, 14) as result',
        [paymentId, token],
      );
      return rows[0]!.result.request_id;
    });

    // Somebody with an account but no business with this workspace.
    outsiderId = await asService((client) => createUser(client, 'fuera@example.test'));
  });

  it('lets the named CLIENT read the request addressed to them', async () => {
    const rows = await asUser(world.clientId, (client) =>
      client.query('select id from public.payment_confirmation_requests where id = $1', [requestId]),
    );
    expect(rows.rows).toHaveLength(1);
  });

  it('lets the OWNER read and manage it', async () => {
    const rows = await asUser(world.ownerId, (client) =>
      client.query('select id from public.payment_confirmation_requests where id = $1', [requestId]),
    );
    expect(rows.rows).toHaveLength(1);
  });

  it('shows a stranger nothing, even with the token in hand', async () => {
    const rows = await asUser(outsiderId, (client) =>
      client.query('select * from public.payment_confirmation_requests'),
    );
    expect(rows.rows).toEqual([]);

    const lookup = await asUser(outsiderId, async (client) => {
      const { rows: result } = await client.query<{ result: Record<string, unknown> }>(
        'select public.confirmation_request_by_token($1) as result',
        [token],
      );
      return result[0]!.result;
    });
    expect(lookup).toEqual({ found: false });
  });

  it('refuses a stranger who tries to confirm with the token', async () => {
    const signature = await signatureTicket(world, outsiderId);
    await expect(
      asUser(outsiderId, (client) =>
        client.query(`select public.confirm_payment_request($1, $2)`, [token, signature.ticketId]),
      ),
    ).rejects.toThrow(/not_your_confirmation/);
  });

  it('refuses an anonymous visitor entirely', async () => {
    const denied = await asAnon((client) =>
      expectDenied(() => client.query('select * from public.payment_confirmation_requests')),
    );
    expect(denied).toMatch(/error|empty/);

    await expect(
      asAnon((client) => client.query(`select public.confirm_payment_request($1, $2)`, [token, randomUUID()])),
    ).rejects.toThrow();
  });

  it('never lets the OWNER sign in their client’s name', async () => {
    const signature = await signatureTicket(world, world.ownerId);
    await expect(
      asUser(world.ownerId, (client) =>
        client.query(`select public.confirm_payment_request($1, $2)`, [token, signature.ticketId]),
      ),
    ).rejects.toThrow(/not_your_confirmation/);

    // Nor by writing the row directly: RLS gives nobody an insert policy.
    const denied = await asUser(world.ownerId, (client) =>
      expectDenied(() =>
        client.query(
          `insert into public.payment_confirmations
             (workspace_id, request_id, payment_id, client_user_id, statement_version, statement_text,
              signature_storage_path, signature_mime_type, signature_size_bytes)
           values ($1, $2, gen_random_uuid(), $3, 'v1', 'x', 'p', 'image/png', 10)`,
          [world.workspaceId, requestId, world.clientId],
        ),
      ),
    );
    expect(denied).toBe('error');
  });

  it('never lets the CLIENT touch the snapshot', async () => {
    const denied = await asUser(world.clientId, (client) =>
      expectDenied(() =>
        client.query('update public.payment_confirmation_requests set payment_amount_minor = 1 where id = $1', [
          requestId,
        ]),
      ),
    );
    expect(denied).toMatch(/error|empty/);

    const linesDenied = await asUser(world.clientId, (client) =>
      expectDenied(() => client.query('update public.payment_confirmation_request_lines set allocated_amount_minor = 1')),
    );
    expect(linesDenied).toMatch(/error|empty/);
  });

  it('never lets the CLIENT create a request for themselves', async () => {
    await expect(
      asUser(world.clientId, (client) =>
        client.query('select public.request_payment_confirmation($1, null, $2, 14)', [
          randomUUID(),
          randomBytes(32).toString('base64url'),
        ]),
      ),
    ).rejects.toThrow();
  });

  it('never lets the CLIENT revoke a request', async () => {
    await expect(
      asUser(world.clientId, (client) =>
        client.query('select public.revoke_payment_confirmation($1, null)', [requestId]),
      ),
    ).rejects.toThrow(/forbidden/);
  });

  it('lets the named CLIENT confirm, and only them', async () => {
    const signature = await signatureTicket(world, world.clientId);
    const result = await asUser(world.clientId, async (client) => {
      const { rows } = await client.query<{ result: { confirmation_id: string } }>(
        `select public.confirm_payment_request($1, $2) as result`,
        [token, signature.ticketId],
      );
      return rows[0]!.result;
    });
    expect(result.confirmation_id).toBeTruthy();

    // Both sides may read the result; nobody else can.
    const clientRead = await asUser(world.clientId, (client) =>
      client.query('select id from public.payment_confirmations'),
    );
    const ownerRead = await asUser(world.ownerId, (client) =>
      client.query('select id from public.payment_confirmations'),
    );
    const outsiderRead = await asUser(outsiderId, (client) =>
      client.query('select id from public.payment_confirmations'),
    );

    expect(clientRead.rows).toHaveLength(1);
    expect(ownerRead.rows).toHaveLength(1);
    expect(outsiderRead.rows).toEqual([]);
  });
});
