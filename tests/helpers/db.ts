import { Pool, type PoolClient } from 'pg';
import { migrate } from '../../scripts/db-bootstrap';

const connectionString = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is not set');

let pool: Pool | undefined;
let migrated = false;

export function getPool(): Pool {
  pool ??= new Pool({ connectionString, max: 6 });
  return pool;
}

/** Applies migrations once per process; the schema is shared by all test files. */
export async function resetSchemaOnce(): Promise<void> {
  if (migrated) return;
  await migrate({ reset: process.env.KEEP_TEST_SCHEMA !== '1', connectionString, quiet: true });
  migrated = true;
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = undefined;
}

// `operational_mode` is a seeded singleton: emptying it would be a schema
// change, not a data reset.
const PRESERVED_TABLES = new Set(['schema_migrations', 'operational_mode']);

/** Empties every business table between tests, keeping the schema. */
export async function truncateAll(): Promise<void> {
  const client = await getPool().connect();
  try {
    const { rows } = await client.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public'",
    );
    const tables = rows
      .map((row) => row.tablename)
      .filter((name) => !PRESERVED_TABLES.has(name))
      .map((name) => `public."${name}"`);

    await client.query(`truncate ${tables.join(', ')}, auth.users restart identity cascade`);
    // A test that failed half-way through READ_ONLY must not poison the next one.
    await client.query("update public.operational_mode set mode = 'NORMAL', reason = null");
  } finally {
    client.release();
  }
}

/** Runs a callback with full privileges (equivalent to the service role). */
export async function asService<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    return await run(client);
  } finally {
    client.release();
  }
}

/**
 * Runs a callback as an authenticated end user, exactly as PostgREST would:
 * the `authenticated` role plus the request's JWT claims. RLS applies.
 */
export async function asUser<T>(userId: string, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    await client.query("select set_config('role', 'authenticated', true)");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: 'authenticated' }),
    ]);
    const result = await run(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.query('reset role').catch(() => undefined);
    client.release();
  }
}

/**
 * Runs with full privileges but with a person's identity in the JWT claims:
 * `auth.uid()` answers, RLS does not apply. Only for the legacy, dormant
 * functions (proposals, invitations) whose EXECUTE was revoked from
 * `authenticated` in 0050 and that their coherence tests still exercise.
 */
export async function asServiceAs<T>(userId: string, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: 'service_role' }),
    ]);
    const result = await run(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Runs as an anonymous visitor. */
export async function asAnon<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    await client.query("select set_config('role', 'anon', true)");
    const result = await run(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.query('reset role').catch(() => undefined);
    client.release();
  }
}

/** Asserts that a query is rejected or returns nothing. */
export async function expectDenied(run: () => Promise<{ rowCount: number | null }>): Promise<'error' | 'empty'> {
  try {
    const result = await run();
    if ((result.rowCount ?? 0) > 0) {
      throw new Error(`Expected access to be denied, but ${result.rowCount} rows came back`);
    }
    return 'empty';
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Expected access')) throw error;
    return 'error';
  }
}
