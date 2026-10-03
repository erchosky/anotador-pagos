/**
 * Production preflight (DEPLOYMENT.md).
 *
 * Answers one question — "is this deployment actually ready for the two people
 * who will use it?" — by asking the real services rather than reading the
 * documentation. Every check prints PASS, FAIL or SKIP; SKIP means the check
 * could not run because a credential is missing, and is never counted as a
 * pass.
 *
 *   pnpm preflight                    check everything reachable
 *   pnpm preflight --create-buckets   create the private buckets that are missing
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { config } from 'dotenv';
import { SCHEMA_VERSION } from '../src/shared/database/migrations';
import { databaseConnection } from '../src/shared/database/ssl';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

type Outcome = 'PASS' | 'FAIL' | 'SKIP';

const results: { name: string; outcome: Outcome; detail: string }[] = [];

function record(name: string, outcome: Outcome, detail: string): void {
  results.push({ name, outcome, detail });
  const mark = outcome === 'PASS' ? '✓' : outcome === 'FAIL' ? '✗' : '–';
  process.stdout.write(`${mark} ${name.padEnd(34)} ${detail}\n`);
}

async function check(name: string, run: () => Promise<string>): Promise<void> {
  try {
    record(name, 'PASS', await run());
  } catch (error) {
    const message = (error as Error).message;
    record(name, message.startsWith('SKIP: ') ? 'SKIP' : 'FAIL', message.replace(/^SKIP: /, ''));
  }
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`SKIP: ${name} is not set`);
  return value;
}

const BUCKETS = ['attachments', 'thumbnails'] as const;


/** Tables a signed-in session may only read (0010_security / 0052). */
const MONEY_TABLES = [
  'payments', 'payment_allocations', 'finance_transactions', 'finance_entries', 'funding_lots', 'source_allocations',
  'billing_periods', 'monthly_closures', 'monthly_closure_events', 'payment_confirmation_requests',
  'payment_confirmation_request_lines', 'payment_confirmations', 'audit_events', 'agreement_rates', 'agreement_pauses',
  'agreements', 'workspaces', 'memberships', 'app_settings', 'idempotency_keys', 'income_sources', 'income_expectations',
  'recurring_income_rules', 'exports', 'rate_limit_counters', 'weekly_report_versions', 'weekly_report_version_blocks',
];

async function storageClient() {
  const url = required('NEXT_PUBLIC_SUPABASE_URL');
  const key = required('SUPABASE_SERVICE_ROLE_KEY');
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(url, key, { auth: { persistSession: false } });
}

async function withDatabase<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const connectionString = required('DATABASE_URL');
  const client = new Client(databaseConnection(connectionString));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const createBuckets = process.argv.includes('--create-buckets');

  process.stdout.write('\nAnotador Pagos · preflight\n\n');

  await check('environment', async () => {
    const missing = [
      'NEXT_PUBLIC_SUPABASE_URL',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'DATABASE_URL',
      'CRON_SECRET',
    ].filter((name) => !process.env[name]);
    if (missing.length > 0) throw new Error(`SKIP: missing ${missing.join(', ')}`);

    if (process.env.AUTH_PROVIDER === 'local') throw new Error('AUTH_PROVIDER=local must not be deployed');
    if (process.env.STORAGE_PROVIDER === 'filesystem') {
      throw new Error('STORAGE_PROVIDER=filesystem must not be deployed');
    }
    if ((process.env.CRON_SECRET ?? '').length < 16) throw new Error('CRON_SECRET is too short');
    return 'all production variables present';
  });

  await check('database TLS', async () => {
    const url = required('DATABASE_URL');
    // The same decision the pool makes, evaluated as production would.
    const { ssl } = databaseConnection(url, { ...process.env, NODE_ENV: 'production' }, () => undefined);
    if (ssl === undefined) throw new Error('SKIP: local database, no TLS');
    if (ssl.rejectUnauthorized !== true || !ssl.ca) throw new Error('the server certificate would not be verified');
    if (/sslmode=/.test(url)) return 'verified against DATABASE_SSL_CA (sslmode in the URL is ignored)';
    return 'verified against DATABASE_SSL_CA';
  });

  await check('connection pooling', async () => {
    const url = required('DATABASE_URL');
    const max = Number(process.env.DATABASE_POOL_MAX ?? 4);
    if (!url.includes('supabase.')) throw new Error('SKIP: not a Supabase database; pooling does not apply');

    const pooled = url.includes('pooler.supabase.com') || url.includes(':6543');
    if (!pooled) throw new Error('DATABASE_URL is a direct connection; use the Supabase pooler on Vercel');
    if (max > 4) throw new Error(`DATABASE_POOL_MAX=${max} is too high behind a pooler`);
    return `pooler, max ${max} per instance`;
  });

  await check('migrations', async () =>
    withDatabase(async (client) => {
      const files = readdirSync(join(process.cwd(), 'supabase', 'migrations'))
        .filter((file) => file.endsWith('.sql'))
        .sort();
      // Only the forward migrations live on disk (supabase/schema stands for
      // everything before them). Two ledgers, one truth: `pnpm db:bootstrap`
      // records the file name in public.schema_migrations; the Supabase MCP
      // records the stem in supabase_migrations.schema_migrations. Production
      // was migrated the second way, so both are read.
      const applied = new Set<string>();
      const ours = await client.query<{ version: string }>(
        `select version from public.schema_migrations
          where to_regclass('public.schema_migrations') is not null`,
      ).catch(() => ({ rows: [] as { version: string }[] }));
      for (const row of ours.rows) applied.add(row.version.replace(/\.sql$/, ''));

      const theirs = await client
        .query<{ name: string }>('select name from supabase_migrations.schema_migrations')
        .catch(() => ({ rows: [] as { name: string }[] }));
      for (const row of theirs.rows) applied.add(row.name);

      const stems = files.map((file) => file.replace(/\.sql$/, ''));
      // A file applied in several pieces (0030a…0030e) counts as applied.
      const pending = stems.filter((stem) => !applied.has(stem) && ![...applied].some((a) => a.startsWith(stem.slice(0, 4))));
      if (pending.length > 0) throw new Error(`pending: ${pending.join(', ')}`);
      return `${files.length} forward migration${files.length === 1 ? '' : 's'} applied`;
    }),
  );

  await check('row level security', async () =>
    withDatabase(async (client) => {
      const withoutRls = await client.query<{ table_name: string }>('select * from app.tables_without_rls()');
      const withoutPolicies = await client.query<{ table_name: string }>(
        'select * from app.tables_without_policies()',
      );
      const problems = [...withoutRls.rows, ...withoutPolicies.rows].map((row) => row.table_name);
      if (problems.length > 0) throw new Error(`unprotected: ${[...new Set(problems)].join(', ')}`);

      const { rows } = await client.query<{ count: string }>(
        `select count(*)::text from pg_tables where schemaname = 'public'`,
      );
      return `${rows[0]!.count} tables, all with RLS and at least one policy`;
    }),
  );

  await check('schema version', async () =>
    withDatabase(async (client) => {
      // One answer for a database built from supabase/schema and one that
      // reached the same state through the forward migrations.
      const { rows } = await client.query<{ v: string }>('select app.schema_version() as v').catch(() => ({ rows: [] as { v: string }[] }));
      if (!rows[0]) throw new Error('app.schema_version() is missing: the database predates 0052');
      if (rows[0].v !== SCHEMA_VERSION) throw new Error(`database says ${rows[0].v}, the code expects ${SCHEMA_VERSION}`);
      return rows[0].v;
    }),
  );

  await check('critical grants', async () =>
    withDatabase(async (client) => {
      // Money, evidence and configuration move only through the functions:
      // no session may write these tables directly, and nothing is callable
      // by anon or PUBLIC. The dormant surface must be gone.
      const { rows: writable } = await client.query<{ t: string }>(
        `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' and c.relname = any($1)
            and (has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete'))`,
        [MONEY_TABLES],
      );
      if (writable.length) throw new Error(`authenticated may write: ${writable.map((r) => r.t).join(', ')}`);
      const { rows: open } = await client.query<{ f: string }>(
        `select p.proname as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'app')
            and not exists (select 1 from pg_depend d where d.objid = p.oid and d.classid = 'pg_proc'::regclass and d.deptype = 'e')
            and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('public', p.oid, 'execute'))`,
      );
      if (open.length) throw new Error(`callable by anon/PUBLIC: ${open.map((r) => r.f).join(', ')}`);
      // Supabase's default ACLs hand ALL on every new relation to anon and
      // authenticated; a view recreated by a migration that only re-granted
      // SELECT kept them (0055). Sessions read views, never write them.
      const { rows: writableViews } = await client.query<{ v: string }>(
        `select c.relname as v from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'v'
            and (has_table_privilege('anon', c.oid, 'select')
              or has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update')
              or has_table_privilege('authenticated', c.oid, 'delete') or has_table_privilege('authenticated', c.oid, 'truncate'))`,
      );
      if (writableViews.length) throw new Error(`views open beyond SELECT for sessions: ${writableViews.map((r) => r.v).join(', ')}`);
      const { rows: dormant } = await client.query<{ n: string }>(
        `select relname as n from pg_class c join pg_namespace ns on ns.oid = c.relnamespace where ns.nspname = 'public' and relname in ('payment_proposals', 'invitations')
         union all
         select proname from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and proname in ('propose_payment', 'create_invitation', 'redeem_invitation')`,
      );
      if (dormant.length) throw new Error(`dormant surface still present: ${dormant.map((r) => r.n).join(', ')}`);
      return `${MONEY_TABLES.length} money tables and every view read-only for sessions; nothing callable by anon; dormant surface gone`;
    }),
  );

  await check('accounts', async () =>
    withDatabase(async (client) => {
      const { rows } = await client.query<{ role: string; count: string }>(
        `select role::text, count(*)::text from public.memberships where status = 'ACTIVE' group by role`,
      );
      const counts = Object.fromEntries(rows.map((row) => [row.role, Number(row.count)]));
      if (counts['OWNER'] !== 1) throw new Error(`expected 1 active OWNER, found ${counts['OWNER'] ?? 0}`);
      if (counts['CLIENT'] !== 1) throw new Error(`expected 1 active CLIENT, found ${counts['CLIENT'] ?? 0}`);

      const linked = await client.query(
        'select 1 from public.agreements where client_user_id is not null limit 1',
      );
      if (linked.rowCount === 0) throw new Error('the agreement has no CLIENT linked');
      return '1 OWNER, 1 CLIENT, agreement linked';
    }),
  );

  await check('pg_cron jobs', async () =>
    withDatabase(async (client) => {
      const available = await client.query("select 1 from pg_extension where extname = 'pg_cron'");
      if (available.rowCount === 0) throw new Error('SKIP: pg_cron is not installed here');
      const { rows } = await client.query<{ jobname: string }>('select jobname from cron.job');
      const expected = ['ensure_billing_periods', 'run_notification_jobs', 'purge_notifications'];
      const missing = expected.filter((job) => !rows.some((row) => row.jobname === job));
      if (missing.length > 0) throw new Error(`not scheduled: ${missing.join(', ')}`);
      const stray = rows.map((row) => row.jobname).filter((job) => !expected.includes(job));
      if (stray.length > 0) throw new Error(`scheduled but retired: ${stray.join(', ')}`);
      return `${expected.length} jobs scheduled`;
    }),
  );

  await check('storage buckets', async () => {
    const supabase = await storageClient();
    const { data, error } = await supabase.storage.listBuckets();
    if (error) throw new Error(error.message);

    const missing = BUCKETS.filter((name) => !data.some((bucket) => bucket.name === name));
    if (missing.length > 0 && createBuckets) {
      for (const name of missing) {
        const created = await supabase.storage.createBucket(name, { public: false });
        if (created.error) throw new Error(`could not create ${name}: ${created.error.message}`);
      }
      return `created ${missing.join(', ')} as private`;
    }
    if (missing.length > 0) throw new Error(`missing: ${missing.join(', ')} (run with --create-buckets)`);

    const publicOnes = data.filter((bucket) => BUCKETS.includes(bucket.name as never) && bucket.public);
    if (publicOnes.length > 0) {
      throw new Error(`these must be private: ${publicOnes.map((bucket) => bucket.name).join(', ')}`);
    }
    return `${BUCKETS.join(', ')} exist and are private`;
  });

  await check('signed URL round trip', async () => {
    const supabase = await storageClient();
    const key = `preflight/${Date.now()}.txt`;

    const uploaded = await supabase.storage.from('attachments').upload(key, Buffer.from('preflight'), {
      contentType: 'text/plain',
    });
    if (uploaded.error) throw new Error(uploaded.error.message);

    try {
      const anonymous = await fetch(
        `${required('NEXT_PUBLIC_SUPABASE_URL')}/storage/v1/object/public/attachments/${key}`,
      );
      if (anonymous.ok) throw new Error('the object is readable without a signature');

      const signed = await supabase.storage.from('attachments').createSignedUrl(key, 60);
      if (signed.error || !signed.data) throw new Error(signed.error?.message ?? 'no signed URL');

      const response = await fetch(signed.data.signedUrl);
      if (!response.ok) throw new Error(`signed URL returned ${response.status}`);
      return 'private by default, readable with a signature';
    } finally {
      await supabase.storage.from('attachments').remove([key]);
    }
  });

  process.stdout.write('\n');
  const failed = results.filter((result) => result.outcome === 'FAIL');
  const skipped = results.filter((result) => result.outcome === 'SKIP');
  process.stdout.write(
    `${results.length - failed.length - skipped.length} passed · ${failed.length} failed · ${skipped.length} blocked\n`,
  );
  if (skipped.length > 0) {
    process.stdout.write('Blocked checks need credentials; they are not passes.\n');
  }
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error: unknown) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
});
