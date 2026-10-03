import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { cronSecretMatches } from '@/shared/env/cron-secret';
import { logger } from '@/shared/logging';
import { storage } from '@/shared/storage';
import { runStorageJobs } from '@/modules/health/jobs';

/**
 * The nightly storage job (AUTOMATIONS.md), in three steps:
 *
 *   1. physical deletion of files whose grace period has run out — the object
 *      goes first, the row is marked second, so a failure leaves a retry, not
 *      a row pointing at nothing;
 *   2. upload tickets nobody consumed before they expired — their objects are
 *      removed and the tickets deleted;
 *   3. an audit of storage against the database: objects with no row, rows
 *      with no object, signatures with no object. Read by `/salud`.
 *
 * Each step is recorded in `job_runs` with an execution id, and the response
 * is an HTTP failure whenever the run as a whole did not do its job: a night
 * where every deletion failed must not look like a night with nothing to do.
 */
export async function GET(request: NextRequest): Promise<Response> {
  if (!cronSecretMatches(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
  }

  const executionId = randomUUID().slice(0, 8);
  const run = await runStorageJobs(await storage(), executionId);

  logger.info({
    event: 'cron.storage_cleanup',
    result: run.ok ? 'ok' : 'error',
    durationMs: run.duration_ms,
    executionId,
    due: run.cleanup.due,
    removed: run.cleanup.removed,
    failed: run.cleanup.failed,
    expiredUploads: run.uploads.expired,
    orphanObjects: run.audit.orphan_objects,
    rowsWithoutObject: run.audit.rows_without_object,
    phaseErrors: Object.keys(run.phase_errors),
  });

  // 500 whenever the run as a whole did not do its job — a phase that threw,
  // or work that was due and none of it succeeded — so the scheduler sees it.
  // The body says exactly which phase, so a partial run is never mistaken for
  // a clean one.
  return NextResponse.json(run, { status: run.ok ? 200 : 500 });
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
