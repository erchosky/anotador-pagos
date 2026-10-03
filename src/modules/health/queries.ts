import 'server-only';

import type { Session } from '@/shared/auth';
import { withServiceRole } from '@/shared/database';
import { LATEST_MIGRATION, SCHEMA_VERSION } from '@/shared/database/migrations';
import { logger } from '@/shared/logging';
import type { StorageAudit } from './jobs';

/**
 * What `/salud` shows the OWNER. Everything is a count, a date or a state;
 * nothing here is a secret or a path, and nothing expensive runs on request —
 * the storage audit is read from its last `job_runs` row.
 */

export interface JobSummary {
  job: string;
  last_run_at: string | null;
  last_ok_at: string | null;
  ok: boolean | null;
  processed: number | null;
  failed: number | null;
  duration_ms: number | null;
  details: Record<string, unknown> | null;
}

export interface HealthReport {
  database: { ok: boolean; latency_ms: number | null; error?: string };
  /** `app.schema_version()` against the code's, and the last forward migration each ledger knows. */
  schema: { version: string | null; expected: string; ok: boolean; latest: string | null; expected_latest: string };
  mode: { mode: Session['mode']; reason: string | null; changed_at: string | null };
  jobs: {
    backup: JobSummary | null;
    restore: JobSummary | null;
    storage_cleanup: JobSummary | null;
    storage_audit: JobSummary | null;
    /** pg_cron, when the database has it (production); absent locally. */
    pg_cron: Array<{ jobname: string; last_run_at: string | null; last_status: string | null }>;
  };
  storage: StorageAudit | null;
  counts: {
    pending_confirmations: number;
    unallocated_minor: number;
    unallocated_payments: number;
    archived_attachments: number;
    open_upload_tickets: number;
  };
}

async function jobSummary(job: string): Promise<JobSummary | null> {
  const row = await withServiceRole((db) =>
    db.one<JobSummary>(
      `select $1::text as job,
              (select started_at::text from public.job_runs where job = $1 order by started_at desc limit 1) as last_run_at,
              (select started_at::text from public.job_runs where job = $1 and ok order by started_at desc limit 1) as last_ok_at,
              r.ok, r.processed, r.failed, r.duration_ms, r.details
         from (select * from public.job_runs where job = $1 order by started_at desc limit 1) r`,
      [job],
    ),
  );
  return row;
}

export async function healthReport(session: Session): Promise<HealthReport> {
  const started = performance.now();
  let database: HealthReport['database'];
  try {
    await withServiceRole((db) => db.query('select 1'));
    database = { ok: true, latency_ms: Math.round(performance.now() - started) };
  } catch (error) {
    logger.error({ event: 'health.database', error });
    database = { ok: false, latency_ms: null, error: 'sin conexión' };
  }

  // The database says which schema it is (scripts/preflight.ts checks the
  // same function). The ledgers only add colour: ours records the file name,
  // the Supabase MCP records the stem. Each probe is its own transaction: a
  // missing relation aborts the transaction it runs in.
  const version = await withServiceRole((db) => db.one<{ v: string }>('select app.schema_version() as v'))
    .then((row) => row?.v ?? null)
    .catch(() => null);
  const stems = new Set<string>();
  const ours = await withServiceRole((db) =>
    db.query<{ version: string }>('select version from public.schema_migrations'),
  ).catch(() => []);
  for (const row of ours) stems.add(row.version.replace(/\.sql$/, ''));
  const theirs = await withServiceRole((db) =>
    db.query<{ name: string }>('select name from supabase_migrations.schema_migrations'),
  ).catch(() => []);
  for (const row of theirs) stems.add(row.name);
  const schema = {
    version,
    expected: SCHEMA_VERSION,
    ok: version === SCHEMA_VERSION,
    latest: [...stems].sort().at(-1) ?? null,
    expected_latest: LATEST_MIGRATION,
  };

  const mode = await withServiceRole((db) =>
    db.one<{ mode: Session['mode']; reason: string | null; changed_at: string | null }>(
      `select mode, reason, changed_at::text from public.operational_mode where singleton`,
    ),
  );

  const [backup, restore, storageCleanup, storageAudit] = await Promise.all([
    jobSummary('backup'),
    jobSummary('restore'),
    jobSummary('storage_cleanup'),
    jobSummary('storage_audit'),
  ]);

  const pgCron = await withServiceRole((db) =>
    db
      .query<{ jobname: string; last_run_at: string | null; last_status: string | null }>(
        `select j.jobname,
                (select d.start_time::text from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1) as last_run_at,
                (select d.status from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1) as last_status
           from cron.job j
          order by j.jobname`,
      )
      .catch(() => []),
  );

  // The page is OWNER-only (requireOwnerPage) and `storage_uploads` is not
  // readable by any user role, so the counts run with the service role,
  // scoped to the OWNER's workspace.
  const counts = await withServiceRole((db) =>
    db.one<HealthReport['counts']>(
      `select
         (select count(*)::int from public.payment_confirmation_requests r
           where r.workspace_id = $1 and r.revoked_at is null and r.expires_at >= now()
             and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id)) as pending_confirmations,
         (select coalesce(sum(available), 0)::int from (
            select p.amount_minor
                  - coalesce((select sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end)
                                from public.payment_allocations pa where pa.payment_id = p.id), 0)
                  - coalesce((select sum(r.amount_minor) from public.payments r
                               where r.parent_payment_id = p.id and r.kind = 'REFUND' and r.status = 'RECORDED'), 0) as available
              from public.payments p
             where p.workspace_id = $1 and p.status = 'RECORDED' and p.kind = 'PAYMENT' and not p.historical) live) as unallocated_minor,
         (select count(*)::int from public.payments p
           where p.workspace_id = $1 and p.status = 'RECORDED' and p.kind = 'PAYMENT' and not p.historical
             and p.amount_minor
                  - coalesce((select sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end)
                                from public.payment_allocations pa where pa.payment_id = p.id), 0)
                  - coalesce((select sum(r.amount_minor) from public.payments r
                               where r.parent_payment_id = p.id and r.kind = 'REFUND' and r.status = 'RECORDED'), 0) > 0) as unallocated_payments,
         (select count(*)::int from public.attachments a
           where a.workspace_id = $1 and a.archived_at is not null and a.deleted_at is null) as archived_attachments,
         (select count(*)::int from public.storage_uploads u
           where u.workspace_id = $1 and u.consumed_at is null and u.expires_at >= now()) as open_upload_tickets`,
      [session.workspaceId],
    ),
  );

  return {
    database,
    schema,
    mode: mode ?? { mode: 'NORMAL', reason: null, changed_at: null },
    jobs: { backup, restore, storage_cleanup: storageCleanup, storage_audit: storageAudit, pg_cron: pgCron },
    storage: (storageAudit?.details as StorageAudit | null) ?? null,
    counts: counts ?? {
      pending_confirmations: 0,
      unallocated_minor: 0,
      unallocated_payments: 0,
      archived_attachments: 0,
      open_upload_tickets: 0,
    },
  };
}
