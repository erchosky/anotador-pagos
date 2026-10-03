/**
 * TLS for the PostgreSQL connection — one decision, shared by the pool and
 * every script that opens its own `pg` client.
 *
 * Until 2026-09-16 each of them did `ssl: { rejectUnauthorized: false }`
 * whenever the host looked like Supabase, and the production URL carried
 * `sslmode=no-verify` on top: encrypted, but to whoever answered. Now:
 *
 *   - a local database (localhost, a private host, `sslmode=disable`) uses no
 *     TLS, as before, so development and the test suites are untouched;
 *   - a remote database verifies the server certificate against the CA in
 *     `DATABASE_SSL_CA` (PEM; Supabase → Project Settings → Database → SSL
 *     configuration → download). `NODE_EXTRA_CA_CERTS` works too, since
 *     verification then runs against Node's trust store;
 *   - in production a remote database without a CA is a configuration error
 *     and the connection is refused before a single byte is sent;
 *   - outside production an operator may set `DATABASE_SSL_INSECURE=true`
 *     to skip verification — explicit, logged, and ignored in production.
 *
 * The `sslmode`/`ssl*` parameters of the URL are stripped: `pg` lets them
 * override an explicit `ssl` option, which is how `no-verify` used to win.
 */

import type { ConnectionOptions } from 'node:tls';

export interface DatabaseConnection {
  connectionString: string;
  ssl: ConnectionOptions | undefined;
}

export interface SslEnvironment {
  DATABASE_SSL_CA?: string | undefined;
  DATABASE_SSL_INSECURE?: string | undefined;
  NODE_ENV?: string | undefined;
  VERCEL_ENV?: string | undefined;
  NODE_EXTRA_CA_CERTS?: string | undefined;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '']);
const SSL_PARAMS = ['sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat', 'sslnegotiation'];

export function isProductionEnvironment(env: SslEnvironment): boolean {
  return env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production';
}

/** A PEM stored as one line in a dashboard has its newlines escaped. */
function normalisePem(value: string): string {
  const pem = value.includes('\\n') ? value.replace(/\\n/g, '\n') : value;
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new Error('DATABASE_SSL_CA must contain a PEM certificate (-----BEGIN CERTIFICATE-----)');
  }
  return pem;
}

function isLocalHost(host: string): boolean {
  const bare = host.toLowerCase();
  return LOCAL_HOSTS.has(bare) || bare.endsWith('.local') || bare.endsWith('.internal');
}

export function databaseConnection(
  connectionString: string,
  env: SslEnvironment = process.env,
  warn: (message: string) => void = (message) => console.warn(message),
): DatabaseConnection {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL is not a valid connection URL');
  }

  const requestedMode = url.searchParams.get('sslmode');
  for (const name of SSL_PARAMS) url.searchParams.delete(name);
  const stripped = url.toString();

  const wantsTls = requestedMode !== 'disable' && (!isLocalHost(url.hostname) || (requestedMode !== null && requestedMode !== 'prefer'));
  if (!wantsTls) {
    return { connectionString: stripped, ssl: undefined };
  }

  if (env.DATABASE_SSL_CA) {
    return { connectionString: stripped, ssl: { ca: normalisePem(env.DATABASE_SSL_CA), rejectUnauthorized: true } };
  }

  const production = isProductionEnvironment(env);
  if (env.DATABASE_SSL_INSECURE === 'true' && !production) {
    warn('DATABASE_SSL_INSECURE=true: the database certificate is NOT verified. Never in production.');
    return { connectionString: stripped, ssl: { rejectUnauthorized: false } };
  }

  if (production) {
    throw new Error(
      'DATABASE_SSL_CA is required in production: the database certificate must be verified. ' +
        'Download the CA from Supabase (Project Settings → Database → SSL configuration) and set it as DATABASE_SSL_CA (PEM).',
    );
  }

  // Development against a remote database: verify against Node's trust store
  // (plus NODE_EXTRA_CA_CERTS). A Supabase certificate fails here with a clear
  // "self-signed certificate in certificate chain" until a CA is provided.
  if (!env.NODE_EXTRA_CA_CERTS) {
    warn('Remote database without DATABASE_SSL_CA: verifying against the system trust store. Set DATABASE_SSL_CA (or DATABASE_SSL_INSECURE=true outside production).');
  }
  return { connectionString: stripped, ssl: { rejectUnauthorized: true } };
}
