import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { issueTicket, registerAttachment } from '../helpers/storage';
import { setupWorld, type World } from '../helpers/world';
import { objectExists, uploadObject } from '../../scripts/storage-io';

/**
 * The nightly storage job, step by step, against the filesystem provider and
 * the test database (Phase 10). The application's pool is pointed at the test
 * database before the modules load.
 */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
process.env.STORAGE_PROVIDER = 'filesystem';

const { auditStorage, purgeDueVersions, purgeExpiredUploads, runStorageJobs } = await import('../../src/modules/health/jobs');
const { filesystemStorage } = await import('../../src/shared/storage/filesystem-storage');

describe('storage jobs', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld();
  });

  it('removes the objects of expired, unconsumed tickets and leaves live ones alone', async () => {
    const stale = await issueTicket({ workspaceId: world.workspaceId, userId: world.ownerId, purpose: 'ATTACHMENT', expiresAt: new Date(Date.now() - 2 * 3_600_000) });
    const fresh = await issueTicket({ workspaceId: world.workspaceId, userId: world.ownerId, purpose: 'ATTACHMENT' });
    const spent = await registerAttachment(world);

    const result = await purgeExpiredUploads(filesystemStorage, 'test0001');
    expect(result).toEqual({ expired: 1, removed: 1, failed: 0 });
    expect(await objectExists(stale.path)).toBe(false);
    expect(await objectExists(fresh.path)).toBe(true);
    expect(await objectExists(spent.path)).toBe(true);
    const tickets = await asService((c) => c.query<{ id: string }>('select id from public.storage_uploads order by created_at'));
    expect(tickets.rows.map((r) => r.id)).not.toContain(stale.ticketId);
    expect(tickets.rows.map((r) => r.id)).toContain(fresh.ticketId);
  });

  it('purges a file whose grace period ran out: object first, row second', async () => {
    const file = await registerAttachment(world);
    await asUser(world.ownerId, (c) => c.query('select public.delete_attachment($1)', [file.attachment_id]));
    expect(await purgeDueVersions(filesystemStorage, 'test0002')).toEqual({ due: 0, removed: 0, failed: 0 });
    await asService((c) => c.query("update public.attachment_versions set pending_deletion_at = now() - interval '1 day' where attachment_id = $1", [file.attachment_id]));
    expect(await purgeDueVersions(filesystemStorage, 'test0003')).toEqual({ due: 1, removed: 1, failed: 0 });
    expect(await objectExists(file.path)).toBe(false);
    const row = await asService((c) => c.query<{ deleted_at: string | null }>('select deleted_at from public.attachment_versions where attachment_id = $1', [file.attachment_id]));
    expect(row.rows[0]!.deleted_at).not.toBeNull();
  });

  it('counts a failed removal without marking the row, so the next night retries it', async () => {
    const file = await registerAttachment(world);
    await asUser(world.ownerId, (c) => c.query('select public.delete_attachment($1)', [file.attachment_id]));
    await asService((c) => c.query("update public.attachment_versions set pending_deletion_at = now() - interval '1 day' where attachment_id = $1", [file.attachment_id]));
    const broken = { ...filesystemStorage, remove: async () => { throw new Error('bucket unreachable'); } };
    expect(await purgeDueVersions(broken, 'test0004')).toEqual({ due: 1, removed: 0, failed: 1 });
    expect(await objectExists(file.path)).toBe(true);
    const row = await asService((c) => c.query<{ deleted_at: string | null }>('select deleted_at from public.attachment_versions where attachment_id = $1', [file.attachment_id]));
    expect(row.rows[0]!.deleted_at).toBeNull();
  });

  it('audits storage against the database: rows without object, signatures without object, orphan objects', async () => {
    const present = await registerAttachment(world);
    const missing = await registerAttachment(world);
    await filesystemStorage.remove([missing.path]);
    // `.uploads/` accumulates objects from other runs (other databases, old
    // seeds); the audit counts them all, so the check is the difference.
    const baseline = (await auditStorage(filesystemStorage, 'test0005a')).orphan_objects;
    const orphan = `attachments/${world.workspaceId}/${crypto.randomUUID()}/${crypto.randomUUID()}.png`;
    await uploadObject(orphan, Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png');

    const audit = await auditStorage(filesystemStorage, 'test0005');
    expect(audit.rows_without_object).toBe(1);
    expect(audit.samples?.rows_without_object).toEqual([missing.path]);
    expect(audit.orphan_objects).toBe(baseline + 1);
    expect(audit.samples?.orphan_objects).not.toContain(present.path);
    expect(audit.ok).toBe(false);

    const run = await asService((c) => c.query<{ ok: boolean; failed: number; execution_id: string }>("select ok, failed, execution_id from public.job_runs where job = 'storage_audit' order by started_at desc limit 1"));
    expect(run.rows[0]).toMatchObject({ ok: false, failed: 1, execution_id: 'test0005' });
    await filesystemStorage.remove([orphan]);
  });

  it('a phase that throws does not stop the others, is recorded, and makes the run not ok', async () => {
    const file = await registerAttachment(world);
    await asUser(world.ownerId, (c) => c.query('select public.delete_attachment($1)', [file.attachment_id]));
    await asService((c) => c.query("update public.attachment_versions set pending_deletion_at = now() - interval '1 day' where attachment_id = $1", [file.attachment_id]));
    const stale = await issueTicket({ workspaceId: world.workspaceId, userId: world.ownerId, purpose: 'ATTACHMENT', expiresAt: new Date(Date.now() - 2 * 3_600_000) });

    // The bucket cannot be listed tonight: the audit phase throws.
    const broken = { ...filesystemStorage, list: async () => { throw new Error('bucket listing unavailable'); } };
    const run = await runStorageJobs(broken, 'test0006');

    expect(run.ok).toBe(false);
    expect(run.phase_errors).toEqual({ audit: 'bucket listing unavailable' });
    // The two earlier phases still did their work.
    expect(run.cleanup).toEqual({ due: 1, removed: 1, failed: 0 });
    expect(run.uploads).toEqual({ expired: 1, removed: 1, failed: 0 });
    expect(await objectExists(file.path)).toBe(false);
    expect(await objectExists(stale.path)).toBe(false);

    const recorded = await asService((c) => c.query<{ ok: boolean; details: { phase_errors: Record<string, string> } }>("select ok, details from public.job_runs where job = 'storage_cleanup' and execution_id = 'test0006'"));
    expect(recorded.rows[0]!.ok).toBe(false);
    expect(recorded.rows[0]!.details.phase_errors).toEqual({ audit: 'bucket listing unavailable' });

    // A clean night is ok, with the audit recorded.
    const clean = await runStorageJobs(filesystemStorage, 'test0007');
    expect(clean.phase_errors).toEqual({});
    expect(clean.ok).toBe(true);
  });

  it('a night with nothing due and one expired ticket removes exactly that object and still audits', async () => {
    const stale = await issueTicket({ workspaceId: world.workspaceId, userId: world.ownerId, purpose: 'ATTACHMENT', expiresAt: new Date(Date.now() - 2 * 3_600_000) });
    let calls = 0;
    const flaky = {
      ...filesystemStorage,
      remove: async (paths: string[]) => {
        calls += 1;
        return filesystemStorage.remove(paths);
      },
    };
    const run = await runStorageJobs(flaky, 'test0008');
    expect(run.uploads).toEqual({ expired: 1, removed: 1, failed: 0 });
    expect(calls).toBe(1);
    expect(await objectExists(stale.path)).toBe(false);
    expect(run.audit.checked).toBeGreaterThanOrEqual(0);
  });
});
