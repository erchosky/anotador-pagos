import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser, expectDenied, getPool } from '../helpers/db';
import { issueTicket, registerAttachment, signatureTicket } from '../helpers/storage';
import { createUser, ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';
import { objectExists } from '../../scripts/storage-io';

/**
 * Regression suite for the final hardening pass (0048, AUDIT_2026-09-15.md).
 * Every case here was either a confirmed bug or an attack the database used to
 * accept when reached directly, without the Server Action in front of it.
 */

async function rpc<T>(userId: string, sql: string, values: unknown[]): Promise<T> {
  return asUser(userId, async (client) => {
    const { rows } = await client.query<{ r: T }>(sql, values);
    return rows[0]!.r;
  });
}

function pay(world: World, amount: number, allocations: Array<{ billing_period_id: string; amount_minor: number }> | null, key: string | null = null) {
  return rpc<{ payment_id: string; allocated_minor: number }>(
    world.ownerId,
    'select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, $6::jsonb, $7) as r',
    [world.agreementId, amount, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, allocations ? JSON.stringify(allocations) : null, key],
  );
}

let tokenCounter = 0;

/** V1: the OWNER records first, then asks for a signature. Returns the request id and its plain token. */
async function requestSignature(world: World, paymentId: string): Promise<{ request_id: string; token: string }> {
  const token = `t${String(tokenCounter++).padStart(3, '0')}`.padEnd(40, 'x');
  const { request_id } = await rpc<{ request_id: string }>(world.ownerId, 'select public.request_payment_confirmation($1, null, $2, 14) as r', [paymentId, token]);
  return { request_id, token };
}

const CONFIRM = 'select public.confirm_payment_request($1, $2) as r';

/** A draft report for a period: its id and the draft version to save against. */
async function draftReport(world: World, periodId: string): Promise<{ report_id: string; draft_version: number }> {
  return asUser(world.ownerId, async (c) => {
    const report_id = (await c.query<{ r: string }>('select public.ensure_weekly_report($1) as r', [periodId])).rows[0]!.r;
    const draft_version = (await c.query<{ v: number }>('select draft_version as v from public.weekly_reports where id = $1', [report_id])).rows[0]!.v;
    return { report_id, draft_version };
  });
}

/** Another OWNER with their own workspace. `setup_workspace` is closed once an OWNER exists, so the rows go in by hand. */
async function secondWorkspace(): Promise<{ ownerB: string; workspaceId: string }> {
  return asService(async (c) => {
    const ownerB = await createUser(c, `owner-b-${randomUUID().slice(0, 8)}@example.test`);
    await c.query(`insert into public.profiles (id, display_name) values ($1, 'Owner B')`, [ownerB]);
    const { rows } = await c.query<{ id: string }>(`insert into public.workspaces (name, timezone) values ('Otro espacio', 'Europe/Madrid') returning id`);
    const workspaceId = rows[0]!.id;
    await c.query('insert into public.app_settings (workspace_id) values ($1)', [workspaceId]);
    await c.query(`insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'OWNER')`, [workspaceId, ownerB]);
    return { ownerB, workspaceId };
  });
}

async function expireRequest(requestId: string): Promise<void> {
  await asService(async (c) => {
    await c.query('alter table public.payment_confirmation_requests disable trigger payment_confirmation_requests_snapshot');
    try {
      await c.query(`update public.payment_confirmation_requests set expires_at = now() - interval '1 hour' where id = $1`, [requestId]);
    } finally {
      await c.query('alter table public.payment_confirmation_requests enable trigger payment_confirmation_requests_snapshot');
    }
  });
}

async function secondClient(world: World, email = 'client-b@example.test'): Promise<{ id: string; agreementId: string }> {
  return asService(async (c) => {
    const id = await createUser(c, email);
    await c.query(`insert into public.profiles (id, display_name) values ($1, 'B')`, [id]);
    await c.query(`insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`, [world.workspaceId, id]);
    const { rows } = await c.query<{ id: string }>(
      `insert into public.agreements (workspace_id, client_user_id, name, status, starts_on) values ($1, $2, 'Acuerdo B', 'ACTIVE', '2026-06-01') returning id`,
      [world.workspaceId, id],
    );
    await c.query(`insert into public.agreement_rates (workspace_id, agreement_id, amount_minor, effective_from) values ($1, $2, 5000, '2026-06-01')`, [
      world.workspaceId,
      rows[0]!.id,
    ]);
    return { id, agreementId: rows[0]!.id };
  });
}

describe('upload tickets: a signature the database can vouch for', () => {
  let world: World;
  let weekA: string;
  let weekB: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const periods = await listPeriods(world);
    weekA = periods[0]!.billing_period_id as string;
    weekB = periods[1]!.billing_period_id as string;
  });

  it('the old overloads that took a path, a mime, a size and a hash are gone', async () => {
    const { rows } = await asService((c) =>
      c.query<{ sig: string }>(
        `select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and p.proname in ('confirm_payment_request', 'confirm_payment_for_payment', 'register_attachment')
          order by 1`,
      ),
    );
    expect(rows.map((r) => r.sig)).toEqual([
      'confirm_payment_for_payment(p_payment uuid, p_signature_upload uuid, p_extra_minor bigint)',
      'confirm_payment_request(p_token text, p_signature_upload uuid, p_extra_minor bigint)',
      'register_attachment(p_workspace uuid, p_kind attachment_kind, p_upload uuid, p_original_filename text, p_thumbnail_upload uuid)',
    ]);
  });

  it('refuses a ticket that does not exist, was not theirs, is for another workspace, expired, or was already used', async () => {
    const { payment_id } = await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]);
    const { token } = await requestSignature(world, payment_id);

    await expect(rpc(world.clientId, CONFIRM, [token, randomUUID()])).rejects.toThrow(/upload_not_found/);

    const ownersTicket = await signatureTicket(world, world.ownerId);
    await expect(rpc(world.clientId, CONFIRM, [token, ownersTicket.ticketId])).rejects.toThrow(/upload_not_yours/);

    const otherWorkspace = await asService(async (c) => {
      const { rows } = await c.query<{ id: string }>(`insert into public.workspaces (name, timezone) values ('Otro', 'Europe/Madrid') returning id`);
      await c.query('insert into public.app_settings (workspace_id) values ($1)', [rows[0]!.id]);
      return rows[0]!.id;
    });
    const foreign = await issueTicket({ workspaceId: otherWorkspace, userId: world.clientId, purpose: 'SIGNATURE' });
    await expect(rpc(world.clientId, CONFIRM, [token, foreign.ticketId])).rejects.toThrow(/upload_wrong_workspace/);

    const stale = await signatureTicket(world, world.clientId, { expiresAt: new Date(Date.now() - 60_000) });
    await expect(rpc(world.clientId, CONFIRM, [token, stale.ticketId])).rejects.toThrow(/upload_expired/);

    const receipt = await issueTicket({ workspaceId: world.workspaceId, userId: world.clientId, purpose: 'PAYMENT_PROOF' });
    await expect(rpc(world.clientId, CONFIRM, [token, receipt.ticketId])).rejects.toThrow(/upload_wrong_purpose/);

    // Nothing above left a confirmation behind.
    const rows = await asService((c) => c.query('select id from public.payment_confirmations where workspace_id = $1', [world.workspaceId]));
    expect(rows.rows).toHaveLength(0);

    const good = await signatureTicket(world, world.clientId);
    const first = await rpc<{ confirmation_id: string }>(world.clientId, CONFIRM, [token, good.ticketId]);
    expect(first.confirmation_id).toBeTruthy();

    // The ticket is spent: another request cannot reuse it.
    const { payment_id: second } = await pay(world, 7500, [{ billing_period_id: weekB, amount_minor: 7500 }]);
    const { token: another } = await requestSignature(world, second);
    await expect(rpc(world.clientId, CONFIRM, [another, good.ticketId])).rejects.toThrow(/upload_already_used/);
  });

  it('refuses a signature that is not a PNG, is too big, or sits under another workspace path', async () => {
    const { payment_id } = await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]);
    const { token } = await requestSignature(world, payment_id);

    const jpeg = await signatureTicket(world, world.clientId, { mimeType: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 1, 2]) });
    await expect(rpc(world.clientId, CONFIRM, [token, jpeg.ticketId])).rejects.toThrow(/signature_not_png/);

    const huge = await signatureTicket(world, world.clientId, { bytes: Buffer.alloc(600_000, 1), withoutObject: true });
    await expect(rpc(world.clientId, CONFIRM, [token, huge.ticketId])).rejects.toThrow(/signature_too_large/);

    const elsewhere = await signatureTicket(world, world.clientId, {
      path: `attachments/${randomUUID()}/firmas/${randomUUID()}.png`,
      withoutObject: true,
    });
    await expect(rpc(world.clientId, CONFIRM, [token, elsewhere.ticketId])).rejects.toThrow(/upload_path_invalid/);
  });

  it('the confirmation row carries exactly what the server measured, and the object is there', async () => {
    const { payment_id } = await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]);
    const { token } = await requestSignature(world, payment_id);
    const ticket = await signatureTicket(world, world.clientId);
    const { confirmation_id } = await rpc<{ confirmation_id: string }>(world.clientId, CONFIRM, [token, ticket.ticketId]);
    const row = await asService((c) =>
      c.query<{ signature_storage_path: string; signature_mime_type: string; signature_size_bytes: string; signature_sha256: Buffer }>(
        'select signature_storage_path, signature_mime_type, signature_size_bytes::text, signature_sha256 from public.payment_confirmations where id = $1',
        [confirmation_id],
      ),
    );
    expect(row.rows[0]).toMatchObject({ signature_storage_path: ticket.path, signature_mime_type: 'image/png', signature_size_bytes: String(ticket.bytes.length) });
    expect(Buffer.from(row.rows[0]!.signature_sha256).equals(ticket.sha256)).toBe(true);
    expect(await objectExists(ticket.path)).toBe(true);
    const spent = await asService((c) => c.query<{ consumed_by: string }>('select consumed_by from public.storage_uploads where id = $1', [ticket.ticketId]));
    expect(spent.rows[0]!.consumed_by).toBe('confirm_payment_request');
  });

  it('two simultaneous signatures of the same request produce exactly one confirmation', async () => {
    const { payment_id } = await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]);
    const { token } = await requestSignature(world, payment_id);
    const [t1, t2] = await Promise.all([signatureTicket(world, world.clientId), signatureTicket(world, world.clientId)]);
    const results = await Promise.allSettled([rpc(world.clientId, CONFIRM, [token, t1.ticketId]), rpc(world.clientId, CONFIRM, [token, t2.ticketId])]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0]!.reason)).toMatch(/already_confirmed/);
    const confirmations = await asService((c) => c.query('select id from public.payment_confirmations where workspace_id = $1', [world.workspaceId]));
    expect(confirmations.rows).toHaveLength(1);
    // Exactly one ticket was spent; the loser's is still open and will be collected.
    const spent = await asService((c) => c.query('select id from public.storage_uploads where consumed_at is not null'));
    expect(spent.rows).toHaveLength(1);
  });

  it('a signature ticket cannot register a file', async () => {
    const signature = await signatureTicket(world, world.ownerId);
    await expect(
      asUser(world.ownerId, (c) => c.query(`select public.register_attachment($1, 'IMAGE'::public.attachment_kind, $2, 'x.png', null)`, [world.workspaceId, signature.ticketId])),
    ).rejects.toThrow(/upload_wrong_purpose/);
  });
});

describe('receipt sharing lives on the link', () => {
  let world: World;
  let paymentA: string;
  let paymentB: string;
  let clientB: { id: string; agreementId: string };

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const periods = await listPeriods(world);
    ({ payment_id: paymentA } = await pay(world, 7500, [{ billing_period_id: periods[0]!.billing_period_id as string, amount_minor: 7500 }]));
    ({ payment_id: paymentB } = await pay(world, 7500, [{ billing_period_id: periods[1]!.billing_period_id as string, amount_minor: 7500 }]));
    clientB = await secondClient(world);
  });

  const readable = (userId: string, ids: string[]) =>
    asUser(userId, (c) => c.query('select attachment_id from public.readable_attachments($1::uuid[])', [ids]));
  const receipts = (userId: string, paymentId: string) =>
    asUser(userId, (c) => c.query<{ attachment_id: string }>('select attachment_id from public.client_payment_attachments where payment_id = $1', [paymentId]));

  it('one file, two payments: shared on A, private on B — and the flag never leaks across', async () => {
    const { attachment_id } = await registerAttachment(world);
    await asUser(world.ownerId, (c) => c.query('select public.link_attachment($1, $2, $3, true)', [attachment_id, 'PAYMENT', paymentA]));
    await asUser(world.ownerId, (c) => c.query('select public.link_attachment($1, $2, $3, false)', [attachment_id, 'PAYMENT', paymentB]));

    expect((await receipts(world.clientId, paymentA)).rows.map((r) => r.attachment_id)).toEqual([attachment_id]);
    expect((await receipts(world.clientId, paymentB)).rows).toHaveLength(0);

    const links = await asService((c) =>
      c.query<{ entity_id: string; shared_with_client: boolean }>('select entity_id, shared_with_client from public.attachment_links where attachment_id = $1 order by entity_id', [attachment_id]),
    );
    expect(Object.fromEntries(links.rows.map((l) => [l.entity_id, l.shared_with_client]))).toEqual({ [paymentA]: true, [paymentB]: false });

    // Un-share on A: B is untouched, and the CLIENT loses the file entirely.
    await asUser(world.ownerId, (c) => c.query('select public.set_attachment_shared($1, $2, $3, false)', [attachment_id, 'PAYMENT', paymentA]));
    expect((await readable(world.clientId, [attachment_id])).rows).toHaveLength(0);
    // Share on B only: visible again, through B.
    await asUser(world.ownerId, (c) => c.query('select public.set_attachment_shared($1, $2, $3, true)', [attachment_id, 'PAYMENT', paymentB]));
    expect((await receipts(world.clientId, paymentB)).rows).toHaveLength(1);
    expect((await receipts(world.clientId, paymentA)).rows).toHaveLength(0);
  });

  it("a payment of another agreement: that CLIENT never sees a receipt shared with this one", async () => {
    const { attachment_id } = await registerAttachment(world);
    await asUser(world.ownerId, (c) => c.query('select public.link_attachment($1, $2, $3, true)', [attachment_id, 'PAYMENT', paymentA]));
    expect((await readable(clientB.id, [attachment_id])).rows).toHaveLength(0);
    expect((await receipts(clientB.id, paymentA)).rows).toHaveLength(0);

    // Now the same file on one of B's payments, shared: B sees it through B, A still through A.
    await asService((c) => c.query("insert into public.billing_periods (workspace_id, agreement_id, starts_on, ends_on, amount_due_minor) values ($1, $2, '2026-06-01', '2026-06-07', 5000)", [world.workspaceId, clientB.agreementId]));
    const period = await asService((c) => c.query<{ id: string }>('select id from public.billing_periods where agreement_id = $1', [clientB.agreementId]));
    const paymentOfB = await rpc<{ payment_id: string }>(
      world.ownerId,
      'select public.record_payment($1, 5000::bigint, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r',
      [clientB.agreementId, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, JSON.stringify([{ billing_period_id: period.rows[0]!.id, amount_minor: 5000 }])],
    );
    await asUser(world.ownerId, (c) => c.query('select public.link_attachment($1, $2, $3, true)', [attachment_id, 'PAYMENT', paymentOfB.payment_id]));
    expect((await readable(clientB.id, [attachment_id])).rows).toHaveLength(1);
    expect((await receipts(clientB.id, paymentA)).rows).toHaveLength(0);
    expect((await receipts(world.clientId, paymentOfB.payment_id)).rows).toHaveLength(0);
  });

  it('withdrawing a week publication leaves a shared receipt shared', async () => {
    const { attachment_id } = await registerAttachment(world);
    await asUser(world.ownerId, (c) => c.query('select public.link_attachment($1, $2, $3, true)', [attachment_id, 'PAYMENT', paymentA]));

    const periods = await listPeriods(world);
    const periodId = periods[0]!.billing_period_id as string;
    const report = await draftReport(world, periodId);
    const version = await asUser(world.ownerId, async (c) => {
      await c.query('select public.save_weekly_report_draft($1, $2, $3, $4::jsonb)', [
        report.report_id,
        report.draft_version,
        'Semana',
        JSON.stringify([{ type: 'IMAGE', content: {}, attachment_id }]),
      ]);
      return (await c.query<{ r: { version_id: string } }>('select public.publish_weekly_report($1, null, null) as r', [report.report_id])).rows[0]!.r.version_id;
    });
    await asUser(world.ownerId, (c) => c.query('select public.withdraw_publication($1, $2)', [version, 'error']));

    // Was: the withdrawal set the file PRIVATE and the receipt vanished for the CLIENT.
    expect((await receipts(world.clientId, paymentA)).rows.map((r) => r.attachment_id)).toEqual([attachment_id]);
    expect((await readable(world.clientId, [attachment_id])).rows).toHaveLength(1);
  });

  it('a file of a movement can never be shared, by any door', async () => {
    const { attachment_id } = await registerAttachment(world, 'DOCUMENT');
    const expense = await rpc<{ transaction_id: string }>(
      world.ownerId,
      `select public.record_expense($1, $2, $3, 1000::bigint, '2026-06-05'::date, 'Comida', null, null, null) as r`,
      [world.workspaceId, world.accounts.paypal, world.categories.food],
    );
    await asUser(world.ownerId, (c) => c.query('select public.link_attachment($1, $2, $3, true)', [attachment_id, 'FINANCE_TRANSACTION', expense.transaction_id]));
    const link = await asService((c) => c.query<{ shared_with_client: boolean }>('select shared_with_client from public.attachment_links where attachment_id = $1', [attachment_id]));
    expect(link.rows[0]!.shared_with_client).toBe(false);
    await expect(
      asUser(world.ownerId, (c) => c.query('select public.set_attachment_shared($1, $2, $3, true)', [attachment_id, 'FINANCE_TRANSACTION', expense.transaction_id])),
    ).rejects.toThrow(/not_shareable/);
  });
});

describe('a report may only carry its own live files', () => {
  let world: World;
  let reportId: string;
  let draftVersion: number;
  let foreignWorkspace: string;
  let foreignAttachment: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const periods = await listPeriods(world);
    const report = await draftReport(world, periods[0]!.billing_period_id as string);
    reportId = report.report_id;
    draftVersion = report.draft_version;

    // Another OWNER, another workspace, one file.
    const other = await secondWorkspace();
    foreignWorkspace = other.workspaceId;
    foreignAttachment = (await registerAttachment({ workspaceId: other.workspaceId, ownerId: other.ownerB })).attachment_id;
  });

  const save = (blocks: unknown[]) =>
    asUser(world.ownerId, (c) => c.query('select public.save_weekly_report_draft($1, $2, $3, $4::jsonb)', [reportId, draftVersion, 'Semana', JSON.stringify(blocks)]));

  it('rejects a draft that names a file of another workspace, and never flips its visibility', async () => {
    await expect(save([{ type: 'IMAGE', content: {}, attachment_id: foreignAttachment }])).rejects.toThrow(/attachment_not_available/);
    const visibility = await asService((c) => c.query<{ visibility: string }>('select visibility::text as visibility from public.attachments where id = $1', [foreignAttachment]));
    expect(visibility.rows[0]!.visibility).toBe('PRIVATE');
    expect(foreignWorkspace).not.toBe(world.workspaceId);
  });

  it('rejects a row written straight into weekly_report_blocks with a foreign file', async () => {
    await expect(
      asService((c) =>
        c.query(`insert into public.weekly_report_blocks (workspace_id, report_id, position, type, content, attachment_id) values ($1, $2, 99, 'IMAGE', '{}', $3)`, [
          world.workspaceId,
          reportId,
          foreignAttachment,
        ]),
      ),
    ).rejects.toThrow(/attachment_not_available/);
  });

  it('rejects a deleted or archived file, on save and again on publish', async () => {
    const own = await registerAttachment(world);
    await save([{ type: 'IMAGE', content: {}, attachment_id: own.attachment_id }]);
    // Deleted between the save and the publish (any other route, hence the service role).
    await asService((c) => c.query('update public.attachments set archived_at = now() where id = $1', [own.attachment_id]));
    await expect(asUser(world.ownerId, (c) => c.query('select public.publish_weekly_report($1, null, null)', [reportId]))).rejects.toThrow(/attachment_not_available/);
    const versions = await asService((c) => c.query('select id from public.weekly_report_versions where report_id = $1', [reportId]));
    expect(versions.rows).toHaveLength(0);
  });

  it('caps the size of a block and the number of blocks', async () => {
    await expect(save(Array.from({ length: 201 }, () => ({ type: 'PARAGRAPH', content: { text: 'x' } })))).rejects.toThrow(/too_many_blocks/);
    await expect(save([{ type: 'PARAGRAPH', content: { text: 'x'.repeat(70_000) } }])).rejects.toThrow(/weekly_report_blocks_content_size|check constraint/);
  });
});

describe('a reply belongs to its thread', () => {
  let world: World;
  let versionA: string;
  let versionB: string;

  async function publish(periodId: string): Promise<string> {
    const report = await draftReport(world, periodId);
    return asUser(world.ownerId, async (c) => {
      await c.query('select public.save_weekly_report_draft($1, $2, $3, $4::jsonb)', [
        report.report_id,
        report.draft_version,
        'Semana',
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'Trabajo' } }]),
      ]);
      return (await c.query<{ r: { version_id: string } }>('select public.publish_weekly_report($1, null, null) as r', [report.report_id])).rows[0]!.r.version_id;
    });
  }

  const comment = (userId: string, subject: string, parent: string | null, body = 'hola') =>
    asUser(userId, (c) =>
      c.query<{ id: string }>(`insert into public.comments (workspace_id, subject_id, parent_comment_id, author_id, body) values ($1, $2, $3, $4, $5) returning id`, [
        world.workspaceId,
        subject,
        parent,
        userId,
        body,
      ]),
    );

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const periods = await listPeriods(world);
    versionA = await publish(periods[0]!.billing_period_id as string);
    versionB = await publish(periods[1]!.billing_period_id as string);
  });

  it('refuses a parent from another thread, a deleted parent, and a reply to a reply', async () => {
    const rootA = (await comment(world.ownerId, versionA, null)).rows[0]!.id;
    await expect(comment(world.clientId, versionB, rootA)).rejects.toThrow(/comment_parent_invalid/);
    await expect(comment(world.clientId, versionA, randomUUID())).rejects.toThrow(/comment_parent_invalid/);

    const reply = (await comment(world.clientId, versionA, rootA)).rows[0]!.id;
    await expect(comment(world.ownerId, versionA, reply)).rejects.toThrow(/comment_depth/);

    await asUser(world.ownerId, (c) => c.query('select public.delete_comment($1)', [rootA]));
    await expect(comment(world.clientId, versionA, rootA)).rejects.toThrow(/comment_parent_deleted/);
  });

  it('deleting a comment works for its author and for the OWNER, and for nobody else (it never did as a plain update)', async () => {
    const mine = (await comment(world.clientId, versionA, null)).rows[0]!.id;
    const theirs = (await comment(world.ownerId, versionA, null)).rows[0]!.id;
    // The path the application used before 0048: refused by the SELECT policy.
    await expect(
      asUser(world.clientId, (c) => c.query('update public.comments set deleted_at = now(), deleted_by = $2 where id = $1 and deleted_at is null', [mine, world.clientId])),
    ).rejects.toThrow(/row-level security/);
    await expect(asUser(world.clientId, (c) => c.query('select public.delete_comment($1)', [theirs]))).rejects.toThrow(/forbidden/);
    await asUser(world.clientId, (c) => c.query('select public.delete_comment($1)', [mine]));
    await asUser(world.ownerId, (c) => c.query('select public.delete_comment($1)', [theirs]));
    const visible = await asUser(world.clientId, (c) => c.query('select id from public.comments where subject_id = $1', [versionA]));
    expect(visible.rows).toHaveLength(0);
    await expect(asUser(world.ownerId, (c) => c.query('select public.delete_comment($1)', [mine]))).rejects.toThrow(/comment_not_found/);
  });

  it('refuses a parent from another workspace even with its UUID', async () => {
    const other = await secondWorkspace();
    const foreignRoot = await asService(async (c) => {
      const { rows: agreement } = await c.query<{ id: string }>(
        `insert into public.agreements (workspace_id, name, status, starts_on) values ($1, 'Acuerdo', 'ACTIVE', '2026-06-01') returning id`,
        [other.workspaceId],
      );
      const period = (
        await c.query<{ id: string }>(
          `insert into public.billing_periods (workspace_id, agreement_id, starts_on, ends_on, amount_due_minor) values ($1, $2, '2026-06-01', '2026-06-07', 5000) returning id`,
          [other.workspaceId, agreement[0]!.id],
        )
      ).rows[0]!.id;
      const report = (await c.query<{ id: string }>('insert into public.weekly_reports (workspace_id, billing_period_id, title) values ($1, $2, $3) returning id', [other.workspaceId, period, 'x'])).rows[0]!.id;
      const version = (
        await c.query<{ id: string }>(
          `insert into public.weekly_report_versions (workspace_id, report_id, version_number, title_snapshot, content_hash, published_by) values ($1, $2, 1, 'x', 'h', $3) returning id`,
          [other.workspaceId, report, other.ownerB],
        )
      ).rows[0]!.id;
      return (await c.query<{ id: string }>(`insert into public.comments (workspace_id, subject_id, author_id, body) values ($1, $2, $3, 'x') returning id`, [other.workspaceId, version, other.ownerB])).rows[0]!.id;
    });
    await expect(comment(world.clientId, versionA, foreignRoot)).rejects.toThrow(/comment_parent_invalid/);
  });
});

describe('quota under a lock', () => {
  it('two uploads that each fit but not together: exactly one is registered', async () => {
    const world = await setupWorld();
    // 3 KB of room for two 2 KB files.
    await asService((c) => c.query('update public.app_settings set storage_max_total_bytes = 3072 where workspace_id = $1', [world.workspaceId]));
    const [t1, t2] = await Promise.all([
      issueTicket({ workspaceId: world.workspaceId, userId: world.ownerId, purpose: 'ATTACHMENT', bytes: Buffer.alloc(2048, 1), withoutObject: true }),
      issueTicket({ workspaceId: world.workspaceId, userId: world.ownerId, purpose: 'ATTACHMENT', bytes: Buffer.alloc(2048, 2), withoutObject: true }),
    ]);
    const register = (ticket: string) =>
      asUser(world.ownerId, (c) => c.query(`select public.register_attachment($1, 'IMAGE'::public.attachment_kind, $2, 'a.png', null)`, [world.workspaceId, ticket]));
    const results = await Promise.allSettled([register(t1.ticketId), register(t2.ticketId)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(String((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/storage_full/);
    const used = await asService((c) => c.query<{ used: string }>('select coalesce(sum(size_bytes), 0)::text as used from public.attachment_versions where workspace_id = $1', [world.workspaceId]));
    expect(used.rows[0]!.used).toBe('2048');
  });
});

describe('operational mode', () => {
  let world: World;
  let weekA: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    weekA = (await listPeriods(world))[0]!.billing_period_id as string;
    await asService((c) => c.query("update public.operational_mode set mode = 'NORMAL'"));
  });

  it('READ_ONLY refuses every user write in the database, allows reads, read receipts and the way back; the service role is exempt', async () => {
    await rpc(world.ownerId, "select public.set_operational_mode('READ_ONLY', 'copia en curso') as r", []);
    expect((await asUser(world.clientId, (c) => c.query<{ mode: string }>('select mode from public.operational_mode'))).rows[0]!.mode).toBe('READ_ONLY');

    await expect(pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }])).rejects.toThrow(/read_only_mode/);
    await expect(rpc(world.ownerId, 'select public.request_payment_confirmation($1, null, $2, 14) as r', [randomUUID(), 'r'.repeat(40)])).rejects.toThrow(/read_only_mode|payment_not_found/);
    await expect(registerAttachment(world)).rejects.toThrow(/read_only_mode/);
    await expect(
      asUser(world.ownerId, (c) => c.query(`select public.record_expense($1, $2, $3, 1000::bigint, '2026-06-05'::date, 'Comida', null, null, null)`, [world.workspaceId, world.accounts.paypal, world.categories.food])),
    ).rejects.toThrow(/read_only_mode/);
    // A direct write is refused before the mode is even consulted: the OWNER's session has no UPDATE on the table.
    await expect(asUser(world.ownerId, (c) => c.query("update public.agreements set name = 'x' where id = $1", [world.agreementId]))).rejects.toThrow(/permission denied|read_only_mode/);

    // Reads are fine.
    const periods = await listPeriods(world);
    expect(periods.length).toBeGreaterThan(0);
    // pg_cron and the service role keep working: maintenance is when they run.
    await asService((c) => c.query("update public.agreements set name = 'Renombrado por mantenimiento' where id = $1", [world.agreementId]));
    // Marking a notification read is not content.
    await asService((c) => c.query(`insert into public.notifications (workspace_id, user_id, type, entity_type, entity_id, payload) values ($1, $2, 'WEEK_PUBLISHED', 'x', $3, '{}')`, [world.workspaceId, world.clientId, randomUUID()]));
    await asUser(world.clientId, (c) => c.query('update public.notifications set read_at = now() where user_id = $1', [world.clientId]));

    // The way back, audited.
    await rpc(world.ownerId, "select public.set_operational_mode('NORMAL', null) as r", []);
    await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]);
    const audit = await asService((c) => c.query<{ event_type: string }>("select event_type from public.audit_events where event_type = 'system.mode_changed' order by created_at"));
    expect(audit.rows).toHaveLength(2);
  });

  it('only the OWNER changes the mode, and only through the function', async () => {
    await expect(rpc(world.clientId, "select public.set_operational_mode('READ_ONLY', null) as r", [])).rejects.toThrow(/forbidden/);
    await expect(asUser(world.ownerId, (c) => c.query("update public.operational_mode set mode = 'READ_ONLY'"))).rejects.toThrow(/permission denied/);
    expect((await asUser(world.ownerId, (c) => c.query<{ mode: string }>('select mode from public.operational_mode'))).rows[0]!.mode).toBe('NORMAL');
  });
});

describe('restore from the bin', () => {
  it('a deleted file comes back while its object exists, and not once it is purged', async () => {
    const world = await setupWorld();
    const file = await registerAttachment(world);
    await asUser(world.ownerId, (c) => c.query('select public.delete_attachment($1)', [file.attachment_id]));
    const listed = await asUser(world.ownerId, (c) => c.query<{ attachment_id: string }>('select attachment_id from public.archived_attachments($1)', [world.workspaceId]));
    expect(listed.rows.map((r) => r.attachment_id)).toEqual([file.attachment_id]);
    await expect(asUser(world.clientId, (c) => c.query('select public.restore_attachment($1)', [file.attachment_id]))).rejects.toThrow(/forbidden/);

    await asUser(world.ownerId, (c) => c.query('select public.restore_attachment($1)', [file.attachment_id]));
    const row = await asService((c) => c.query<{ archived_at: string | null; pending_deletion_at: string | null }>('select archived_at, pending_deletion_at from public.attachments where id = $1', [file.attachment_id]));
    expect(row.rows[0]).toEqual({ archived_at: null, pending_deletion_at: null });
    const version = await asService((c) => c.query<{ pending_deletion_at: string | null }>('select pending_deletion_at from public.attachment_versions where attachment_id = $1', [file.attachment_id]));
    expect(version.rows[0]!.pending_deletion_at).toBeNull();

    // Purged by the cleanup job: nothing to bring back.
    await asUser(world.ownerId, (c) => c.query('select public.delete_attachment($1)', [file.attachment_id]));
    await asService((c) => c.query('update public.attachment_versions set deleted_at = now() where attachment_id = $1', [file.attachment_id]));
    await expect(asUser(world.ownerId, (c) => c.query('select public.restore_attachment($1)', [file.attachment_id]))).rejects.toThrow(/attachment_purged/);
  });
});

describe('seen, once', () => {
  it('records the first view by the named CLIENT only, and the OWNER reads it', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const weekA = (await listPeriods(world))[0]!.billing_period_id as string;
    const { payment_id } = await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]);
    const { request_id } = await requestSignature(world, payment_id);
    const viewed = () => asService((c) => c.query<{ v: string | null }>('select client_viewed_at::text as v from public.payment_confirmation_requests where id = $1', [request_id]));

    await asUser(world.ownerId, (c) => c.query("select public.mark_viewed('confirmation_request', $1)", [request_id]));
    const other = await secondClient(world);
    await asUser(other.id, (c) => c.query("select public.mark_viewed('confirmation_request', $1)", [request_id]));
    expect((await viewed()).rows[0]!.v).toBeNull();

    await asUser(world.clientId, (c) => c.query("select public.mark_viewed('confirmation_request', $1)", [request_id]));
    const first = (await viewed()).rows[0]!.v;
    expect(first).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await asUser(world.clientId, (c) => c.query("select public.mark_viewed('confirmation_request', $1)", [request_id]));
    expect((await viewed()).rows[0]!.v).toBe(first);

    const state = await rpc<{ client_viewed_at: string | null }>(world.ownerId, 'select public.payment_confirmation_state($1) as r', [payment_id]);
    expect(new Date(state.client_viewed_at!).getTime()).toBe(new Date(first!).getTime());
    // The dormant proposal kind is gone.
    await expect(asUser(world.clientId, (c) => c.query("select public.mark_viewed('proposal', $1)", [request_id]))).rejects.toThrow(/invalid_kind/);
  });

  it('also works while READ_ONLY, because it is a receipt and not content', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const weekA = (await listPeriods(world))[0]!.billing_period_id as string;
    const { payment_id } = await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]);
    const { request_id } = await requestSignature(world, payment_id);
    await rpc(world.ownerId, "select public.set_operational_mode('READ_ONLY', null) as r", []);
    await asUser(world.clientId, (c) => c.query("select public.mark_viewed('confirmation_request', $1)", [request_id]));
    const seen = await asService((c) => c.query<{ v: string | null }>('select client_viewed_at::text as v from public.payment_confirmation_requests where id = $1', [request_id]));
    expect(seen.rows[0]!.v).not.toBeNull();
    await rpc(world.ownerId, "select public.set_operational_mode('NORMAL', null) as r", []);
  });
});

describe('an expired link', () => {
  it('lets the named CLIENT ask once for a new one; the OWNER is notified once; nothing is minted', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const weekA = (await listPeriods(world))[0]!.billing_period_id as string;
    const { payment_id } = await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]);
    const token = 'k'.repeat(40);
    const { request_id } = await rpc<{ request_id: string }>(world.ownerId, 'select public.request_payment_confirmation($1, null, $2, 14) as r', [payment_id, token]);

    await expect(rpc(world.clientId, 'select public.request_new_confirmation_link($1) as r', [token])).rejects.toThrow(/request_not_expired/);
    await expireRequest(request_id);

    const other = await secondClient(world);
    await expect(rpc(other.id, 'select public.request_new_confirmation_link($1) as r', [token])).rejects.toThrow(/request_not_found/);

    const first = await rpc<{ notified: boolean }>(world.clientId, 'select public.request_new_confirmation_link($1) as r', [token]);
    const second = await rpc<{ notified: boolean }>(world.clientId, 'select public.request_new_confirmation_link($1) as r', [token]);
    expect(first.notified).toBe(true);
    expect(second.notified).toBe(false);
    const notes = await asService((c) => c.query("select id from public.notifications where type = 'CONFIRMATION_LINK_REQUESTED'"));
    expect(notes.rows).toHaveLength(1);
    const requests = await asService((c) => c.query('select id from public.payment_confirmation_requests where payment_id = $1', [payment_id]));
    expect(requests.rows).toHaveLength(1);
  });
});

describe('ceilings in the schema', () => {
  it('refuses grotesque free text and money beyond an int4', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const weekA = (await listPeriods(world))[0]!.billing_period_id as string;
    await expect(
      rpc(world.ownerId, 'select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, $5, null, null) as r', [
        world.agreementId,
        '2026-06-15T10:00:00Z',
        world.methods.paypal,
        world.accounts.paypal,
        'n'.repeat(2001),
      ]),
    ).rejects.toThrow(/payments_notes_check/);
    await expect(pay(world, 2_147_483_648, [{ billing_period_id: weekA, amount_minor: 1 }])).rejects.toThrow(/money_minor_int4_range/);
    await expect(
      asService((c) => c.query("update public.billing_periods set void_reason = $1 where id = $2", ['r'.repeat(501), weekA])),
    ).rejects.toThrow(/billing_periods_void_reason_length/);
  });
});

describe('a removed membership ends access', () => {
  it('the CLIENT whose membership is revoked reads nothing and cannot act, whatever token they still hold', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const weekA = (await listPeriods(world))[0]!.billing_period_id as string;
    const { payment_id } = await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]);
    const { token } = await requestSignature(world, payment_id);
    const ticket = await signatureTicket(world, world.clientId);

    // What the session query asks (src/shared/auth/session.ts): an ACTIVE membership.
    const before = await asService((c) => c.query("select 1 from public.memberships where user_id = $1 and status = 'ACTIVE'", [world.clientId]));
    expect(before.rows).toHaveLength(1);
    await asService((c) => c.query("update public.memberships set status = 'REVOKED', revoked_at = now() where user_id = $1", [world.clientId]));
    const after = await asService((c) => c.query("select 1 from public.memberships where user_id = $1 and status = 'ACTIVE'", [world.clientId]));
    expect(after.rows).toHaveLength(0);

    expect(await expectDenied(() => asUser(world.clientId, (c) => c.query('select id from public.client_payments')))).toBe('empty');
    expect(await expectDenied(() => asUser(world.clientId, (c) => c.query('select billing_period_id from public.billing_period_balances')))).toBe('empty');
    await expect(rpc(world.clientId, CONFIRM, [token, ticket.ticketId])).rejects.toThrow(/not_your_confirmation/);
  });
});

describe('functions and privileges', () => {
  it('no function in public or app is callable by anon or PUBLIC, and every one has a pinned search_path', async () => {
    const { rows } = await asService((c) =>
      c.query<{ name: string; problem: string }>(
        `select n.nspname || '.' || p.proname as name,
                case when has_function_privilege('anon', p.oid, 'execute') then 'anon can execute'
                     when has_function_privilege('public', p.oid, 'execute') then 'PUBLIC can execute'
                     when p.prokind = 'f' and (p.proconfig is null or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')) then 'no search_path'
                end as problem
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'app')
            and not exists (select 1 from pg_depend d where d.objid = p.oid and d.classid = 'pg_proc'::regclass and d.deptype = 'e')
          order by 1`,
      ),
    );
    expect(rows.filter((r) => r.problem !== null)).toEqual([]);
  });

  it('nobody signed in can read or write upload tickets or job runs directly, and the CLIENT cannot read job runs', async () => {
    const world = await setupWorld();
    expect(await expectDenied(() => asUser(world.ownerId, (c) => c.query('select id from public.storage_uploads')))).toBe('error');
    expect(await expectDenied(() => asUser(world.clientId, (c) => c.query('select id from public.storage_uploads')))).toBe('error');
    await expect(
      asUser(world.clientId, (c) =>
        c.query(`insert into public.storage_uploads (workspace_id, user_id, purpose, storage_path, mime_type, size_bytes, sha256) values ($1, $2, 'SIGNATURE', 'attachments/x/y.png', 'image/png', 1, $3)`, [
          world.workspaceId,
          world.clientId,
          Buffer.alloc(32),
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    await asService((c) => c.query(`insert into public.job_runs (job, execution_id, ok) values ('backup', 'abc12345', true)`));
    expect((await asUser(world.ownerId, (c) => c.query('select id from public.job_runs'))).rows).toHaveLength(1);
    expect(await expectDenied(() => asUser(world.clientId, (c) => c.query('select id from public.job_runs')))).toBe('empty');
  });
});

describe('concurrency', () => {
  let world: World;
  let periods: string[];

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-07-05');
    periods = (await listPeriods(world)).map((p) => p.billing_period_id as string);
  });

  it('the same payment submitted twice at once records one payment', async () => {
    const key = 'double-submit-' + randomUUID();
    const results = await Promise.allSettled([pay(world, 7500, [{ billing_period_id: periods[0]!, amount_minor: 7500 }], key), pay(world, 7500, [{ billing_period_id: periods[0]!, amount_minor: 7500 }], key)]);
    const payments = await asService((c) => c.query('select id from public.payments where workspace_id = $1', [world.workspaceId]));
    expect(payments.rows).toHaveLength(1);
    // The second call waits for the first to commit and gets the same answer:
    // idempotent under concurrency, not a bare unique violation (0048).
    const ids = results.map((r) => (r.status === 'fulfilled' ? (r.value as { payment_id: string }).payment_id : `rejected: ${String(r.reason)}`));
    expect(ids).toEqual([payments.rows[0]!.id, payments.rows[0]!.id]);
  });

  it('two simultaneous reallocations of one payment end in exactly one valid state', async () => {
    const { payment_id } = await pay(world, 15000, [
      { billing_period_id: periods[0]!, amount_minor: 7500 },
      { billing_period_id: periods[1]!, amount_minor: 7500 },
    ]);
    const reallocate = (allocations: unknown) => rpc(world.ownerId, 'select public.reallocate_payment($1, $2::jsonb, null) as r', [payment_id, JSON.stringify(allocations)]);
    const results = await Promise.allSettled([
      reallocate([{ billing_period_id: periods[1]!, amount_minor: 7500 }, { billing_period_id: periods[2]!, amount_minor: 7500 }]),
      reallocate([{ billing_period_id: periods[2]!, amount_minor: 7500 }, { billing_period_id: periods[3]!, amount_minor: 7500 }]),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);

    // One valid state: the payment is fully allocated to one of the two requested sets, never more than itself.
    const net = await asService((c) =>
      c.query<{ billing_period_id: string; net: string }>(
        `select billing_period_id, sum(case when kind = 'ALLOCATION' then amount_minor else -amount_minor end)::text as net
           from public.payment_allocations where payment_id = $1 group by billing_period_id having sum(case when kind = 'ALLOCATION' then amount_minor else -amount_minor end) <> 0 order by 1`,
        [payment_id],
      ),
    );
    const total = net.rows.reduce((sum, row) => sum + Number(row.net), 0);
    expect(total).toBe(15000);
    const allocated = new Set(net.rows.map((r) => r.billing_period_id));
    const candidates = [new Set([periods[1], periods[2]]), new Set([periods[2], periods[3]])];
    expect(candidates.some((set) => set.size === allocated.size && [...set].every((id) => allocated.has(id as string)))).toBe(true);
    const invariant = await asService((c) => c.query('select 1 from public.payments p where p.id = $1 and app.payment_allocated(p.id) > p.amount_minor', [payment_id]));
    expect(invariant.rows).toHaveLength(0);
  });

  it('two simultaneous refunds never exceed the refundable amount', async () => {
    const { payment_id } = await pay(world, 7500, [{ billing_period_id: periods[0]!, amount_minor: 7500 }]);
    const refund = (amount: number) =>
      rpc(world.ownerId, 'select public.record_refund($1, $2::bigint, $3::timestamptz, null, $4) as r', [payment_id, amount, '2026-06-20T10:00:00Z', 'refund-' + randomUUID()]);
    const results = await Promise.allSettled([refund(5000), refund(5000)]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled').length;
    expect(fulfilled).toBe(1);
    const refunded = await asService((c) => c.query<{ r: string }>('select app.payment_refunded($1)::text as r', [payment_id]));
    expect(Number(refunded.rows[0]!.r)).toBe(5000);
  });
});

describe('push subscriptions (0049)', () => {
  it("each person manages their own devices and sees nobody else's; the service role reads them all for delivery", async () => {
    const world = await setupWorld();
    const insert = (userId: string, endpoint: string) =>
      asUser(userId, (c) =>
        c.query(
          `insert into public.push_subscriptions (workspace_id, user_id, endpoint, p256dh, auth) values ($1, $2, $3, 'k', 'a')`,
          [world.workspaceId, userId, endpoint],
        ),
      );
    await insert(world.ownerId, 'https://push.example/owner');
    await insert(world.clientId, 'https://push.example/client');
    // Not in somebody else's name, neither on insert nor by reassigning a row.
    await insert(world.ownerId, 'https://push.example/x');
    await expect(
      asUser(world.ownerId, (c) => c.query(`update public.push_subscriptions set user_id = $1 where endpoint = 'https://push.example/x'`, [world.clientId])),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asUser(world.ownerId, (c) =>
        c.query(`insert into public.push_subscriptions (workspace_id, user_id, endpoint, p256dh, auth) values ($1, $2, 'https://push.example/y', 'k', 'a')`, [world.workspaceId, world.clientId]),
      ),
    ).rejects.toThrow(/row-level security/);

    const mine = await asUser(world.clientId, (c) => c.query<{ endpoint: string }>('select endpoint from public.push_subscriptions'));
    expect(mine.rows.map((r) => r.endpoint)).toEqual(['https://push.example/client']);
    expect((await asService((c) => c.query('select 1 from public.push_subscriptions'))).rows).toHaveLength(3);
    await asUser(world.clientId, (c) => c.query('delete from public.push_subscriptions'));
    expect((await asService((c) => c.query('select 1 from public.push_subscriptions'))).rows).toHaveLength(2);
  });
});

describe('push: the endpoint belongs to whoever is signed in on that browser (0050)', () => {
  it('the CLIENT re-registers an endpoint the OWNER registered on the same browser; a plain upsert was refused by RLS', async () => {
    const world = await setupWorld();
    const endpoint = 'https://push.example/same-browser';
    // What the action used to run, as the user: refused once the row belongs to somebody else.
    const upsert = (userId: string) =>
      asUser(userId, (c) =>
        c.query(
          `insert into public.push_subscriptions (workspace_id, user_id, endpoint, p256dh, auth) values ($1, $2, $3, 'k', 'a')
           on conflict (endpoint) do update set user_id = excluded.user_id, workspace_id = excluded.workspace_id`,
          [world.workspaceId, userId, endpoint],
        ),
      );
    await upsert(world.ownerId);
    await expect(upsert(world.clientId)).rejects.toThrow(/row-level security/);

    // Through the function: the row moves to the CLIENT, once, with their keys.
    const id = await rpc<string>(world.clientId, "select public.register_push_subscription($1, 'k2', 'a2', 'Safari') as r", [endpoint]);
    const row = await asService((c) => c.query<{ user_id: string; p256dh: string; disabled_at: string | null }>('select user_id, p256dh, disabled_at from public.push_subscriptions where endpoint = $1', [endpoint]));
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0]).toMatchObject({ user_id: world.clientId, p256dh: 'k2', disabled_at: null });
    expect(id).toBeTruthy();

    // And back to the OWNER when they sign in again on that browser.
    await rpc(world.ownerId, "select public.register_push_subscription($1, 'k3', 'a3', null) as r", [endpoint]);
    const again = await asService((c) => c.query<{ user_id: string }>('select user_id from public.push_subscriptions where endpoint = $1', [endpoint]));
    expect(again.rows[0]!.user_id).toBe(world.ownerId);

    // Only the current holder may remove it; a stranger and anon cannot register at all.
    await rpc(world.clientId, 'select public.remove_push_subscription($1) as r', [endpoint]);
    expect((await asService((c) => c.query('select 1 from public.push_subscriptions where endpoint = $1', [endpoint]))).rows).toHaveLength(1);
    await rpc(world.ownerId, 'select public.remove_push_subscription($1) as r', [endpoint]);
    expect((await asService((c) => c.query('select 1 from public.push_subscriptions where endpoint = $1', [endpoint]))).rows).toHaveLength(0);
    await expect(rpc(world.ownerId, "select public.register_push_subscription('http://insecure.example/x', 'k', 'a', null) as r", [])).rejects.toThrow(/invalid_endpoint/);
    const stranger = await asService(async (c) => createUser(c, 'nobody@example.test'));
    await expect(rpc(stranger, "select public.register_push_subscription($1, 'k', 'a', null) as r", [endpoint])).rejects.toThrow(/forbidden/);
  });

  it('OWNER signs out on a shared phone: the endpoint is forgotten, so a nudge for the OWNER has nowhere to go while the CLIENT uses it', async () => {
    const world = await setupWorld();
    const endpoint = 'https://push.example/shared-phone';
    await rpc(world.ownerId, "select public.register_push_subscription($1, 'k', 'a', 'Safari') as r", [endpoint]);

    // The server half of signing out (signOutAction): forget the endpoint as the person leaving.
    await rpc(world.ownerId, 'select public.remove_push_subscription($1) as r', [endpoint]);

    // What the dispatcher would find for the OWNER now: nothing.
    const forOwner = await asService((c) =>
      c.query('select 1 from public.push_subscriptions where user_id = $1 and disabled_at is null', [world.ownerId]),
    );
    expect(forOwner.rows).toHaveLength(0);

    // The CLIENT signs in on the same phone without enabling push: still nothing for the OWNER,
    // and nothing for the CLIENT either — no row means no push, whoever is signed in.
    const anyRow = await asService((c) => c.query('select 1 from public.push_subscriptions where endpoint = $1', [endpoint]));
    expect(anyRow.rows).toHaveLength(0);

    // Forgetting an endpoint that is already gone (browser unsubscribed first, or a second tab) is not an error.
    await expect(rpc(world.ownerId, 'select public.remove_push_subscription($1) as r', [endpoint])).resolves.not.toThrow();
  });
});

describe('weeks are locked in one order (0050)', () => {
  it('two payments allocating the same two weeks in opposite orders, twenty times at once, never deadlock', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-07-05');
    const periods = (await listPeriods(world)).map((p) => p.billing_period_id as string);
    const [a, b] = [periods[0]!, periods[1]!];
    const { payment_id: p1 } = await pay(world, 5000, []);
    const { payment_id: p2 } = await pay(world, 5000, []);
    const reallocate = (payment: string, plan: unknown) =>
      rpc(world.ownerId, 'select public.reallocate_payment($1, $2::jsonb, null) as r', [payment, JSON.stringify(plan)]);

    const failures: string[] = [];
    for (let round = 0; round < 20; round += 1) {
      const results = await Promise.allSettled([
        reallocate(p1, [{ billing_period_id: a, amount_minor: 2500 }, { billing_period_id: b, amount_minor: 2500 }]),
        reallocate(p2, [{ billing_period_id: b, amount_minor: 2500 }, { billing_period_id: a, amount_minor: 2500 }]),
      ]);
      for (const r of results) if (r.status === 'rejected') failures.push(String(r.reason));
    }
    expect(failures.filter((f) => /deadlock/i.test(f))).toEqual([]);
    expect(failures).toEqual([]);

    // The function locks the plan's weeks up front, in (starts_on, id) order.
    const source = await asService((c) => c.query<{ src: string }>("select pg_get_functiondef('public.reallocate_payment(uuid, jsonb, text)'::regprocedure) as src"));
    expect(source.rows[0]!.src).toMatch(/app\.lock_payment_periods\(p_payment, p_allocations\)/);
    for (const fn of ['app.record_payment_core(uuid, bigint, timestamptz, uuid, uuid, text, text, jsonb, text, boolean)', 'public.record_refund(uuid, bigint, timestamptz, text, text, bigint)', 'public.void_payment(uuid, text, text)']) {
      const def = await asService((c) => c.query<{ src: string }>('select pg_get_functiondef($1::regprocedure) as src', [fn]));
      expect(def.rows[0]!.src, fn).toMatch(/app\.lock_payment_periods\(/);
    }
    const helper = await asService((c) => c.query<{ src: string }>("select pg_get_functiondef('app.lock_payment_periods(uuid, jsonb)'::regprocedure) as src"));
    expect(helper.rows[0]!.src).toMatch(/order by bp\.starts_on, bp\.id\s+for update/);
  });
});

describe('the pool', () => {
  it('is still healthy after the concurrent cases', async () => {
    expect(getPool().totalCount).toBeLessThanOrEqual(6);
  });
});
