import 'server-only';

import { withServiceRole } from '@/shared/database';
import { logger } from '@/shared/logging';
import type { StorageProvider } from '@/shared/storage';
import { parseStoragePath } from '@/shared/storage/paths';

import { runFailed } from './run-failed';

export { runFailed };

/**
 * The storage jobs behind `/api/cron/storage-cleanup`, split so each can be
 * exercised on its own and so `/salud` can read what they found.
 */

export interface JobRunRecord {
  job: string;
  executionId: string;
  ok: boolean;
  processed: number;
  failed: number;
  durationMs: number;
  details: Record<string, unknown>;
}

export async function recordJobRun(record: JobRunRecord): Promise<void> {
  await withServiceRole((db) =>
    db.query(
      `insert into public.job_runs (job, execution_id, started_at, finished_at, ok, processed, failed, duration_ms, details)
       values ($1, $2, now() - ($6::int || ' milliseconds')::interval, now(), $3, $4, $5, $6, $7::jsonb)`,
      [record.job, record.executionId, record.ok, record.processed, record.failed, record.durationMs, JSON.stringify(record.details)],
    ),
  );
}

interface DueVersion {
  id: string;
  storage_path: string;
  thumbnail_path: string | null;
}

/** Step 1: objects whose grace period ran out. The object goes first, the row is marked second. */
export async function purgeDueVersions(provider: StorageProvider, executionId: string) {
  const due = await withServiceRole((db) =>
    db.query<DueVersion>(
      `select id, storage_path, thumbnail_path
         from public.attachment_versions
        where deleted_at is null
          and pending_deletion_at is not null
          and pending_deletion_at <= now()
        order by pending_deletion_at
        limit 200`,
    ),
  );

  let removed = 0;
  let failed = 0;

  for (const version of due) {
    const paths = [version.storage_path, ...(version.thumbnail_path ? [version.thumbnail_path] : [])];
    try {
      await provider.remove(paths);
      await withServiceRole((db) =>
        db.query('update public.attachment_versions set deleted_at = now() where id = $1', [version.id]),
      );
      removed += 1;
    } catch (error) {
      // One unhappy object must not stop the rest; the next run retries it.
      failed += 1;
      logger.error({
        event: 'cron.storage_cleanup.object',
        entityType: 'attachment_version',
        entityId: version.id,
        error,
        context: { executionId },
      });
    }
  }

  return { due: due.length, removed, failed };
}

/** Step 2: tickets that expired unconsumed — bytes nobody ever vouched for. */
export async function purgeExpiredUploads(provider: StorageProvider, executionId: string) {
  const expired = await withServiceRole((db) =>
    db.query<{ id: string; storage_path: string }>(
      `select id, storage_path
         from public.storage_uploads
        where consumed_at is null and expires_at < now() - interval '1 hour'
        order by expires_at
        limit 200`,
    ),
  );

  let removed = 0;
  let failed = 0;
  for (const ticket of expired) {
    try {
      await provider.remove([ticket.storage_path]);
      await withServiceRole((db) =>
        db.query('delete from public.storage_uploads where id = $1 and consumed_at is null', [ticket.id]),
      );
      removed += 1;
    } catch (error) {
      failed += 1;
      logger.error({ event: 'cron.storage_cleanup.upload', entityId: ticket.id, error, context: { executionId } });
    }
  }

  return { expired: expired.length, removed, failed };
}

export interface StorageAudit {
  checked: number;
  orphan_objects: number;
  rows_without_object: number;
  signatures_without_object: number;
  ok: boolean;
  /** A few examples, for the health page; never the whole list. */
  samples?: { orphan_objects: string[]; rows_without_object: string[]; signatures_without_object: string[] };
}

/**
 * Step 3: does storage agree with the database? Every path the database
 * expects is checked for existence; every object in the buckets is checked
 * for a row (an attachment version, a signature, or an open ticket). Results
 * go to `job_runs` so `/salud` shows the last audit instead of running one.
 */
export async function auditStorage(provider: StorageProvider, executionId: string): Promise<StorageAudit> {
  const expected = await withServiceRole((db) =>
    db.query<{ path: string; kind: 'ATTACHMENT' | 'SIGNATURE' | 'UPLOAD' }>(
      `select storage_path as path, 'ATTACHMENT' as kind from public.attachment_versions where deleted_at is null
       union all
       select thumbnail_path, 'ATTACHMENT' from public.attachment_versions where deleted_at is null and thumbnail_path is not null
       union all
       select signature_storage_path, 'SIGNATURE' from public.payment_confirmations
       union all
       select signature_storage_path, 'SIGNATURE' from public.day_cancellations where signature_storage_path is not null
       union all
       select proof_storage_path, 'ATTACHMENT' from public.payment_notices where proof_storage_path is not null
       union all
       select storage_path, 'UPLOAD' from public.storage_uploads where consumed_at is null`,
    ),
  );

  const known = new Set(expected.map((row) => row.path));
  const rowsWithoutObject: string[] = [];
  const signaturesWithoutObject: string[] = [];

  for (const row of expected) {
    if (row.kind === 'UPLOAD') continue;
    if (!(await provider.exists(row.path))) {
      (row.kind === 'SIGNATURE' ? signaturesWithoutObject : rowsWithoutObject).push(row.path);
    }
  }

  const orphans: string[] = [];
  for (const bucket of ['attachments', 'thumbnails'] as const) {
    for (const path of await provider.list(bucket)) {
      try {
        parseStoragePath(path);
      } catch {
        orphans.push(path);
        continue;
      }
      if (!known.has(path)) orphans.push(path);
    }
  }

  const audit: StorageAudit = {
    checked: expected.length,
    orphan_objects: orphans.length,
    rows_without_object: rowsWithoutObject.length,
    signatures_without_object: signaturesWithoutObject.length,
    ok: rowsWithoutObject.length === 0 && signaturesWithoutObject.length === 0,
    samples: {
      orphan_objects: orphans.slice(0, 10),
      rows_without_object: rowsWithoutObject.slice(0, 10),
      signatures_without_object: signaturesWithoutObject.slice(0, 10),
    },
  };

  await recordJobRun({
    job: 'storage_audit',
    executionId,
    ok: audit.ok,
    processed: audit.checked,
    failed: audit.rows_without_object + audit.signatures_without_object,
    durationMs: 0,
    details: { ...audit },
  });

  return audit;
}

export interface StorageRun {
  execution_id: string;
  cleanup: { due: number; removed: number; failed: number };
  uploads: { expired: number; removed: number; failed: number };
  audit: StorageAudit;
  /** Which phases threw before finishing. A phase that threw did not run its later steps; the others still ran. */
  phase_errors: Partial<Record<'cleanup' | 'uploads' | 'audit', string>>;
  duration_ms: number;
  ok: boolean;
}

/**
 * The nightly run: three independent phases. A phase that throws is recorded
 * and the next one still runs — a bucket listing that fails must not stop
 * the deletions that were due, and vice versa. The run is `ok` only when no
 * phase threw and no phase failed wholesale.
 */
export async function runStorageJobs(provider: StorageProvider, executionId: string): Promise<StorageRun> {
  const started = performance.now();
  const run: StorageRun = {
    execution_id: executionId,
    cleanup: { due: 0, removed: 0, failed: 0 },
    uploads: { expired: 0, removed: 0, failed: 0 },
    audit: { checked: 0, orphan_objects: 0, rows_without_object: 0, signatures_without_object: 0, ok: false },
    phase_errors: {},
    duration_ms: 0,
    ok: false,
  };

  const phase = async (name: keyof StorageRun['phase_errors'], work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      run.phase_errors[name] = String((error as Error).message ?? error);
      logger.error({ event: `cron.storage_cleanup.${name}`, error, context: { executionId } });
    }
  };

  await phase('cleanup', async () => {
    run.cleanup = await purgeDueVersions(provider, executionId);
  });
  await phase('uploads', async () => {
    run.uploads = await purgeExpiredUploads(provider, executionId);
  });
  await phase('audit', async () => {
    run.audit = await auditStorage(provider, executionId);
  });

  run.duration_ms = Math.round(performance.now() - started);
  run.ok =
    Object.keys(run.phase_errors).length === 0 &&
    !runFailed({ fatal: false, cleanup: run.cleanup, uploads: run.uploads });

  await recordJobRun({
    job: 'storage_cleanup',
    executionId,
    ok: run.ok,
    processed: run.cleanup.removed + run.uploads.removed,
    failed: run.cleanup.failed + run.uploads.failed + Object.keys(run.phase_errors).length,
    durationMs: run.duration_ms,
    details: { ...run },
  }).catch((error: unknown) => logger.error({ event: 'cron.storage_cleanup.record_failed', error }));

  return run;
}
