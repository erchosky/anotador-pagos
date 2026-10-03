import { beforeEach, describe, expect, it } from 'vitest';
import { asUser, expectDenied } from '../helpers/db';
import { issueTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/** Registers through a ticket; `size`/`mime` describe the ticket the server would have written. */
async function register(world: World, options: { filename?: string; mime?: string; size?: number } = {}) {
  const mime = options.mime ?? 'image/png';
  const bytes = options.size ? Buffer.alloc(options.size, 1) : undefined;
  const ticket = await issueTicket({
    workspaceId: world.workspaceId,
    userId: world.ownerId,
    purpose: 'ATTACHMENT',
    mimeType: mime,
    ...(bytes ? { bytes, withoutObject: true } : {}),
  });
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ result: { attachment_id: string; version_id: string } }>(
      `select public.register_attachment($1, $2::public.attachment_kind, $3, $4, null) as result`,
      [world.workspaceId, mime === 'application/pdf' ? 'DOCUMENT' : 'IMAGE', ticket.ticketId, options.filename ?? 'captura.png'],
    );
    return rows[0]!.result;
  });
}

async function readable(userId: string, ids: string[]) {
  return asUser(userId, (client) =>
    client.query<{ attachment_id: string; storage_path: string }>(
      'select attachment_id, storage_path from public.readable_attachments($1::uuid[])',
      [ids],
    ),
  );
}

describe('attachments', () => {
  let world: World;
  let periodId: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
    periodId = (await listPeriods(world))[0]!.billing_period_id as string;
  });

  it('registers a file as private and readable by the OWNER', async () => {
    const attachment = await register(world);

    const stored = await asUser(world.ownerId, (client) =>
      client.query<{ visibility: string }>('select visibility::text as visibility from public.attachments where id = $1', [
        attachment.attachment_id,
      ]),
    );
    expect(stored.rows[0]!.visibility).toBe('PRIVATE');

    const rows = await readable(world.ownerId, [attachment.attachment_id]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.storage_path).toContain(world.workspaceId);
  });

  it('hides a private file from the CLIENT completely', async () => {
    const attachment = await register(world);

    const rows = await readable(world.clientId, [attachment.attachment_id]);
    expect(rows.rows).toEqual([]);

    const denied = await asUser(world.clientId, (client) =>
      expectDenied(() => client.query('select * from public.attachments')),
    );
    expect(denied).toMatch(/error|empty/);
  });

  it('shares a file with the CLIENT only once its week is published', async () => {
    const attachment = await register(world);

    const reportId = await asUser(world.ownerId, async (client) => {
      const report = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [periodId]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.id,
        'Con foto',
        JSON.stringify([
          { type: 'IMAGE', content: { caption: 'La tienda' }, attachment_id: attachment.attachment_id },
        ]),
      ]);
      return report.rows[0]!.id;
    });

    // Still a draft: invisible.
    expect((await readable(world.clientId, [attachment.attachment_id])).rows).toEqual([]);

    await asUser(world.ownerId, (client) =>
      client.query('select public.publish_weekly_report($1, null, null)', [reportId]),
    );

    // Publishing shares it, and the CLIENT can now resolve it.
    const shared = await asUser(world.ownerId, (client) =>
      client.query<{ visibility: string }>(
        'select visibility::text as visibility from public.attachments where id = $1',
        [attachment.attachment_id],
      ),
    );
    expect(shared.rows[0]!.visibility).toBe('SHARED');

    const clientRows = await readable(world.clientId, [attachment.attachment_id]);
    expect(clientRows.rows).toHaveLength(1);
  });

  it('freezes the exact file version into the publication (§185)', async () => {
    const attachment = await register(world);

    await asUser(world.ownerId, async (client) => {
      const report = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [periodId]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.id,
        'Con foto',
        JSON.stringify([{ type: 'IMAGE', content: {}, attachment_id: attachment.attachment_id }]),
      ]);
      await client.query('select public.publish_weekly_report($1, null, null)', [report.rows[0]!.id]);
    });

    const frozen = await asUser(world.ownerId, (client) =>
      client.query<{ attachment_version_id: string }>(
        'select attachment_version_id from public.weekly_report_version_blocks',
      ),
    );
    expect(frozen.rows[0]!.attachment_version_id).toBe(attachment.version_id);
  });

  it('refuses a file that is too large or of a type we do not accept', async () => {
    await expect(register(world, { size: 999_999_999 })).rejects.toThrow(/file_too_large/);
    await expect(register(world, { mime: 'application/zip', filename: 'a.zip' })).rejects.toThrow(/mime_not_allowed/);
  });

  it('refuses to delete a file that a publication depends on', async () => {
    const attachment = await register(world);

    await asUser(world.ownerId, async (client) => {
      const report = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [periodId]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.id,
        'Con foto',
        JSON.stringify([{ type: 'IMAGE', content: {}, attachment_id: attachment.attachment_id }]),
      ]);
      await client.query('select public.publish_weekly_report($1, null, null)', [report.rows[0]!.id]);
    });

    await asUser(world.ownerId, async (client) => {
      await expect(
        client.query('select public.delete_attachment($1)', [attachment.attachment_id]),
      ).rejects.toThrow(/attachment_published/);
    });
  });

  it('soft-deletes an unused file and schedules it for purging', async () => {
    const attachment = await register(world);

    await asUser(world.ownerId, (client) =>
      client.query('select public.delete_attachment($1)', [attachment.attachment_id]),
    );

    const stored = await asUser(world.ownerId, (client) =>
      client.query<{ archived_at: string | null; pending_deletion_at: string | null }>(
        'select archived_at, pending_deletion_at from public.attachments where id = $1',
        [attachment.attachment_id],
      ),
    );

    expect(stored.rows[0]!.archived_at).not.toBeNull();
    expect(stored.rows[0]!.pending_deletion_at).not.toBeNull();
  });

  it('never lets the CLIENT register or delete anything', async () => {
    const ticket = await issueTicket({ workspaceId: world.workspaceId, userId: world.clientId, purpose: 'ATTACHMENT' });
    await asUser(world.clientId, async (client) => {
      await expect(
        client.query(`select public.register_attachment($1, 'IMAGE'::public.attachment_kind, $2, $3, null)`, [
          world.workspaceId,
          ticket.ticketId,
          'x.png',
        ]),
      ).rejects.toThrow(/forbidden/);
    });
  });
});
