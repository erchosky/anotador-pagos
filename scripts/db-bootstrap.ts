/**
 * Builds or updates the database in DATABASE_URL. Idempotent: applied
 * migrations are tracked in `public.schema_migrations`.
 *
 *   pnpm db:bootstrap          an empty database is built from the canonical
 *                              schema (supabase/schema); an existing one gets
 *                              the forward migrations it is missing
 *   pnpm db:reset              drop the public schema and build it again from
 *                              the canonical schema
 *
 * `supabase/schema/` is the whole database as it is today, in eleven files by
 * domain. `supabase/migrations/` holds only forward migrations: the delta a
 * database that already exists (production) needs to reach the same state.
 * Every forward migration is folded into the schema as it is written, so the
 * schema always includes everything up to SCHEMA_INCLUDES_THROUGH; a fresh
 * build records those files in the ledger with the checksum `schema` and
 * applies only what comes after (supabase/SCHEMA.md).
 */

import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Client } from 'pg';
import { config } from 'dotenv';
import { databaseConnection } from '../src/shared/database/ssl';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

const SCHEMA_DIR = join(process.cwd(), 'supabase', 'schema');
const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
/** The last forward migration already folded into `supabase/schema`. Later ones apply on top. */
export const SCHEMA_INCLUDES_THROUGH = '0064';
const BOOTSTRAP_FILE = join(process.cwd(), 'supabase', 'local', '00-bootstrap.sql');

const sqlFiles = (dir: string): string[] => readdirSync(dir).filter((file) => file.endsWith('.sql')).sort();

export async function migrate(options: { reset?: boolean; connectionString?: string; quiet?: boolean } = {}) {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');

  const client = new Client(databaseConnection(connectionString));
  await client.connect();
  const log = (message: string) => {
    if (!options.quiet) process.stdout.write(`${message}\n`);
  };
  const applyFile = async (dir: string, file: string, label: string) => {
    log(`• ${label}/${file}`);
    await client.query('begin');
    try {
      await client.query(readFileSync(join(dir, file), 'utf8'));
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw new Error(`${label}/${file} failed: ${(error as Error).message}`, { cause: error });
    }
  };

  try {
    // The shim recreates `auth.uid()` and friends. On a real Supabase project
    // those already exist and are theirs; overwriting them, or dropping the
    // public schema, is exactly the accident this guard exists to prevent.
    const isSupabase =
      /supabase\./.test(connectionString) ||
      ((await client.query("select 1 from pg_roles where rolname = 'supabase_admin'")).rowCount ?? 0) > 0;

    if (isSupabase && options.reset) {
      throw new Error('Refusing to reset a Supabase database. Drop and recreate the project instead.');
    }

    if (options.reset) {
      log('• dropping public schema');
      await client.query('drop schema if exists public cascade');
      await client.query('create schema public');
      await client.query('drop schema if exists auth cascade');
      await client.query('drop schema if exists app cascade');
    }

    if (isSupabase) {
      log('• Supabase detected: skipping the local shim (it provides auth and the roles)');
    } else {
      log('• applying local bootstrap shim');
      await client.query(readFileSync(BOOTSTRAP_FILE, 'utf8'));
    }

    await client.query(`
      create table if not exists public.schema_migrations (
        version text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )
    `);
    // The ledger is the bootstrap's own: nobody but the service role reads it.
    await client.query('alter table public.schema_migrations enable row level security');

    const forward = sqlFiles(MIGRATIONS_DIR);
    const applied = new Map<string, string>(
      (await client.query<{ version: string; checksum: string }>('select version, checksum from public.schema_migrations'))
        .rows.map((row) => [row.version, row.checksum]),
    );

    // An empty database (a reset, a new machine, CI) is built from the schema:
    // never from a chain of migrations, which no longer exists.
    const fresh = applied.size === 0 && (await client.query("select 1 from pg_tables where schemaname = 'public' and tablename = 'workspaces'")).rowCount === 0;
    if (fresh) {
      for (const file of sqlFiles(SCHEMA_DIR)) await applyFile(SCHEMA_DIR, file, 'schema');
      const covered = forward.filter((file) => file.slice(0, 4) <= SCHEMA_INCLUDES_THROUGH);
      for (const file of covered) {
        await client.query('insert into public.schema_migrations (version, checksum) values ($1, $2)', [file, 'schema']);
        applied.set(file, 'schema');
      }
      log(`✓ canonical schema applied (includes ${covered.length} forward migration${covered.length === 1 ? '' : 's'})`);
    }

    for (const file of forward) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex').slice(0, 16);
      const previous = applied.get(file);

      if (previous === checksum || previous === 'schema' || previous === 'baseline') continue;
      if (previous && previous !== checksum) {
        throw new Error(
          `Migration ${file} changed after being applied. Create a new migration instead, or run pnpm db:reset.`,
        );
      }

      log(`• ${file}`);
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into public.schema_migrations (version, checksum) values ($1, $2)', [file, checksum]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed: ${(error as Error).message}`, { cause: error });
      }
    }

    log('✓ database up to date');
  } finally {
    await client.end();
  }
}

const isDirectRun = process.argv[1]?.endsWith('db-bootstrap.ts');
if (isDirectRun) {
  migrate({ reset: process.argv.includes('--reset') }).catch((error: unknown) => {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exit(1);
  });
}
