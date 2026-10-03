import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A blank variable is an absent variable.
 *
 * `.env.example` ships `AUTH_PROVIDER=""` and `STORAGE_PROVIDER=""` for the
 * reader to fill in. dotenv passes those through as `''`, an enum rejected
 * them, and the throw happened deep inside the first database call — which the
 * sign-in action catches and reports as "Usuario o contraseña incorrectos". A
 * fresh installation copying the example file could not log in and was told the
 * password was wrong. These assertions are that bug, written down.
 */

const KEYS = [
  'AUTH_PROVIDER',
  'STORAGE_PROVIDER',
  'LOCAL_AUTH_SECRET',
  'CRON_SECRET',
  'SUPABASE_SERVICE_ROLE_KEY',
  'DATABASE_URL',
  'DATABASE_SSL_CA',
  'DATABASE_SSL_INSECURE',
  'LOG_LEVEL',
  'DATABASE_POOL_MAX',
] as const;

const original = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of KEYS) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

/** A fresh module registry, so `serverEnv()`'s cache does not survive. */
async function loadEnv() {
  vi.resetModules();
  return import('./env');
}

describe('server environment', () => {
  it('accepts a .env.example copied verbatim', async () => {
    for (const key of KEYS) process.env[key] = '';
    process.env['DATABASE_URL'] = 'postgresql://localhost:5432/anotador';

    const { serverEnv } = await loadEnv();
    const env = serverEnv();

    expect(env.AUTH_PROVIDER).toBeUndefined();
    expect(env.STORAGE_PROVIDER).toBeUndefined();
    expect(env.CRON_SECRET).toBeUndefined();
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.DATABASE_POOL_MAX).toBe(4);
  });

  it('still reads the values that are set', async () => {
    process.env['AUTH_PROVIDER'] = 'local';
    process.env['STORAGE_PROVIDER'] = 'filesystem';
    process.env['LOG_LEVEL'] = 'warn';
    process.env['DATABASE_POOL_MAX'] = '8';

    const { serverEnv } = await loadEnv();
    const env = serverEnv();

    expect(env.AUTH_PROVIDER).toBe('local');
    expect(env.STORAGE_PROVIDER).toBe('filesystem');
    expect(env.LOG_LEVEL).toBe('warn');
    expect(env.DATABASE_POOL_MAX).toBe(8);
  });

  it('still rejects a value that is wrong rather than missing', async () => {
    process.env['AUTH_PROVIDER'] = 'ldap';

    const { serverEnv } = await loadEnv();
    expect(() => serverEnv()).toThrow(/AUTH_PROVIDER/);
  });
});

describe('configurationStatus', () => {
  it('asks for the Supabase variables by default', async () => {
    for (const key of KEYS) delete process.env[key];

    const { configurationStatus } = await loadEnv();
    const status = configurationStatus();

    expect(status.mode).toBe('supabase');
    expect(status.configured).toBe(false);
    expect(status.requirements.map((requirement) => requirement.name)).toContain('SUPABASE_SERVICE_ROLE_KEY');
  });

  it('asks for the local ones when the development providers are chosen', async () => {
    process.env['AUTH_PROVIDER'] = 'local';
    process.env['DATABASE_URL'] = 'postgresql://localhost:5432/anotador';
    process.env['LOCAL_AUTH_SECRET'] = 'a-secret-of-at-least-16';

    const { configurationStatus } = await loadEnv();
    const status = configurationStatus();

    expect(status.mode).toBe('local');
    expect(status.configured).toBe(true);
  });

  describe('in production the database certificate is verified', () => {
    const remote = 'postgresql://postgres.ref:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres';
    const PEM = '-----BEGIN CERTIFICATE-----\n' + 'M'.repeat(64) + '\n-----END CERTIFICATE-----';

    // `NODE_ENV` is typed read-only by Next; the test needs to lie about it.
    const env = process.env as Record<string, string | undefined>;
    const nodeEnv = env['NODE_ENV'];
    afterEach(() => {
      env['NODE_ENV'] = nodeEnv;
    });

    function productionEnv() {
      env['NODE_ENV'] = 'production';
      process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'service-role-key-of-some-length';
      process.env['DATABASE_URL'] = remote;
      delete process.env['AUTH_PROVIDER'];
      delete process.env['STORAGE_PROVIDER'];
    }

    it('refuses a remote database without DATABASE_SSL_CA', async () => {
      productionEnv();
      const { serverEnv } = await loadEnv();
      expect(() => serverEnv()).toThrow(/DATABASE_SSL_CA is required in production/);
    });

    it('accepts it with the CA, and never the insecure switch', async () => {
      productionEnv();
      process.env['DATABASE_SSL_CA'] = PEM;
      let mod = await loadEnv();
      expect(mod.serverEnv().DATABASE_SSL_CA).toBe(PEM);

      process.env['DATABASE_SSL_INSECURE'] = 'true';
      mod = await loadEnv();
      expect(() => mod.serverEnv()).toThrow(/DATABASE_SSL_INSECURE is not allowed in production/);
    });

    it('a local database needs no CA even in production', async () => {
      productionEnv();
      process.env['DATABASE_URL'] = 'postgresql://postgres@localhost:5432/anotador';
      const { serverEnv } = await loadEnv();
      expect(serverEnv().DATABASE_SSL_CA).toBeUndefined();
    });
  });
});
