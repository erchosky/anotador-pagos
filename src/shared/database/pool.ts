import 'server-only';

import { Pool, type PoolClient } from 'pg';
import { AppError, fromPostgresError } from '@/shared/errors';
import { serverEnv } from '@/shared/env';
import { logger } from '@/shared/logging';
import { databaseConnection } from './ssl';

/**
 * PostgreSQL access (ADR-014).
 *
 * Every query runs inside a transaction that impersonates the requesting user
 * exactly the way PostgREST would, so RLS is the enforcement layer for reads
 * and writes alike.
 *
 * Round trips are the cost that matters: from a serverless function to a
 * managed database each statement is a network hop, and a page that issues
 * twenty of them is slow however fast each one is. The transaction setup here
 * is one hop (`begin` and both `set_config` calls in a single simple-protocol
 * query), the commit is another, and everything in between is the page's own
 * work. `timings` counts them so a slow page can be explained, not guessed at.
 */

let pool: Pool | undefined;

function getPool(): Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is not configured');
    }
    const connection = databaseConnection(connectionString, process.env, (message) => logger.warn({ event: 'db.ssl', message }));
    pool = new Pool({
      connectionString: connection.connectionString,
      ssl: connection.ssl,
      max: serverEnv().DATABASE_POOL_MAX,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
    });
    pool.on('error', (error) => logger.error({ event: 'db.pool_error', error }));
  }
  return pool;
}

export interface QueryRunner {
  query<T = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<T[]>;
  one<T = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<T | null>;
  /** Calls a PostgreSQL function that returns a single jsonb payload. */
  rpc<T>(functionName: string, values: readonly unknown[]): Promise<T>;
}

/** A statement slower than this is logged on its own, with its first line. */
const SLOW_STATEMENT_MS = 250;

interface TransactionStats {
  statements: number;
  dbMs: number;
}

function runner(client: PoolClient, stats: TransactionStats): QueryRunner {
  // A pooled client executes one statement at a time. Firing two through the
  // same runner (a stray Promise.all) is a bug: node-postgres serialises them
  // today and will throw from pg@9, so we throw now, where it is findable.
  let busy = false;

  async function run<T>(text: string, work: () => Promise<T>): Promise<T> {
    if (busy) {
      throw new Error(
        'Two queries were issued on the same connection at once. Await them in sequence, or use separate transactions.',
      );
    }
    busy = true;
    const started = performance.now();
    try {
      return await work();
    } catch (error) {
      throw fromPostgresError(error as { code?: string; message?: string });
    } finally {
      busy = false;
      const elapsed = performance.now() - started;
      stats.statements += 1;
      stats.dbMs += elapsed;
      if (elapsed >= SLOW_STATEMENT_MS) {
        logger.warn({
          event: 'db.slow_statement',
          durationMs: Math.round(elapsed),
          statement: text.replace(/\s+/g, ' ').trim().slice(0, 160),
        });
      }
    }
  }

  return {
    async query(text, values = []) {
      return run(text, async () => (await client.query(text, values as unknown[])).rows);
    },
    async one<T = Record<string, unknown>>(text: string, values: readonly unknown[] = []) {
      const rows = await this.query<T>(text, values);
      return rows[0] ?? null;
    },
    async rpc(functionName, values) {
      const placeholders = values.map((_, index) => `$${index + 1}`).join(', ');
      const text = `select ${functionName}(${placeholders}) as result`;
      return run(text, async () => (await client.query(text, values as unknown[])).rows[0]?.result as never);
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs a unit of work as the given user. Everything inside is one transaction:
 * either all of it lands or none of it does.
 */
export async function withUser<T>(userId: string, work: (db: QueryRunner) => Promise<T>): Promise<T> {
  // The id is interpolated into a simple-protocol query (parameters are not
  // allowed alongside `begin`), so it has to be exactly a UUID and nothing else.
  if (!UUID.test(userId)) {
    throw new AppError('UNAUTHENTICATED', { context: { reason: 'malformed user id' } });
  }
  const claims = JSON.stringify({ sub: userId.toLowerCase(), role: 'authenticated' });

  const stats: TransactionStats = { statements: 0, dbMs: 0 };
  const started = performance.now();
  const client = await getPool().connect();
  const waitedMs = performance.now() - started;
  try {
    await client.query(
      `begin; select set_config('role', 'authenticated', true), set_config('request.jwt.claims', '${claims}', true)`,
    );
    const result = await work(runner(client, stats));
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw AppError.from(error);
  } finally {
    // Nothing runs outside the transaction: `set_config(…, true)` is
    // transaction-local, so the role and the claims are gone at commit or
    // rollback. That is what lets this pool sit behind a transaction-mode
    // pooler (Supavisor on 6543) on serverless, where a statement after the
    // commit could land on a different backend.
    client.release();
    logger.debug({
      event: 'db.transaction',
      statements: stats.statements + 2,
      dbMs: Math.round(stats.dbMs),
      poolWaitMs: Math.round(waitedMs),
      durationMs: Math.round(performance.now() - started),
    });
  }
}

/**
 * Runs with full privileges. Only for operations that have no authenticated
 * user by definition: the owner bootstrap, invitation redemption and the cron
 * routes. Never reachable from a user-facing action without an explicit check.
 */
export async function withServiceRole<T>(work: (db: QueryRunner) => Promise<T>): Promise<T> {
  const stats: TransactionStats = { statements: 0, dbMs: 0 };
  const client = await getPool().connect();
  try {
    await client.query('begin');
    const result = await work(runner(client, stats));
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw AppError.from(error);
  } finally {
    client.release();
  }
}
