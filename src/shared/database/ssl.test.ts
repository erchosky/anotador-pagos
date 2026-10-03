import { describe, expect, it } from 'vitest';
import { databaseConnection, isProductionEnvironment } from './ssl';

const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
const REMOTE = 'postgresql://postgres.ref:secret@aws-0-eu-central-1.pooler.supabase.com:5432/postgres';
const quiet = () => undefined;

describe('databaseConnection', () => {
  it('a local database uses no TLS, in any environment', () => {
    for (const env of [{ NODE_ENV: 'test' }, { NODE_ENV: 'production' }]) {
      expect(databaseConnection('postgresql://postgres@localhost:5432/anotador_pagos_test', env, quiet).ssl).toBeUndefined();
      expect(databaseConnection('postgresql://postgres@127.0.0.1:5432/x', env, quiet).ssl).toBeUndefined();
    }
  });

  it('production with a remote database verifies against DATABASE_SSL_CA', () => {
    const { ssl, connectionString } = databaseConnection(REMOTE, { NODE_ENV: 'production', DATABASE_SSL_CA: PEM }, quiet);
    expect(ssl).toEqual({ ca: PEM, rejectUnauthorized: true });
    expect(connectionString).toBe(REMOTE);
  });

  it('production without a CA refuses to connect at all — never rejectUnauthorized: false', () => {
    expect(() => databaseConnection(REMOTE, { NODE_ENV: 'production' }, quiet)).toThrow(/DATABASE_SSL_CA is required in production/);
    expect(() => databaseConnection(REMOTE, { VERCEL_ENV: 'production' }, quiet)).toThrow(/DATABASE_SSL_CA is required in production/);
    // The escape hatch is ignored in production.
    expect(() => databaseConnection(REMOTE, { NODE_ENV: 'production', DATABASE_SSL_INSECURE: 'true' }, quiet)).toThrow(/required in production/);
  });

  it('sslmode=no-verify in the URL cannot override the decision', () => {
    const url = `${REMOTE}?sslmode=no-verify&application_name=x`;
    const result = databaseConnection(url, { NODE_ENV: 'production', DATABASE_SSL_CA: PEM }, quiet);
    expect(result.connectionString).not.toContain('sslmode');
    expect(result.connectionString).toContain('application_name=x');
    expect(result.ssl).toMatchObject({ rejectUnauthorized: true });
    expect(() => databaseConnection(url, { NODE_ENV: 'production' }, quiet)).toThrow(/required in production/);
  });

  it('outside production the insecure mode is explicit and loud', () => {
    const warnings: string[] = [];
    const { ssl } = databaseConnection(REMOTE, { NODE_ENV: 'development', DATABASE_SSL_INSECURE: 'true' }, (m) => warnings.push(m));
    expect(ssl).toEqual({ rejectUnauthorized: false });
    expect(warnings[0]).toMatch(/NOT verified/);
  });

  it('outside production without a CA it verifies against the system store and says so', () => {
    const warnings: string[] = [];
    const { ssl } = databaseConnection(REMOTE, { NODE_ENV: 'development' }, (m) => warnings.push(m));
    expect(ssl).toEqual({ rejectUnauthorized: true });
    expect(warnings).toHaveLength(1);
  });

  it('a one-line PEM from a dashboard is unescaped; garbage is refused', () => {
    const oneLine = PEM.replace(/\n/g, '\\n');
    expect(databaseConnection(REMOTE, { NODE_ENV: 'production', DATABASE_SSL_CA: oneLine }, quiet).ssl).toEqual({ ca: PEM, rejectUnauthorized: true });
    expect(() => databaseConnection(REMOTE, { NODE_ENV: 'production', DATABASE_SSL_CA: 'not a pem' }, quiet)).toThrow(/PEM/);
  });

  it('sslmode=disable on a remote host is honoured (private networks); a local host with sslmode=require gets TLS', () => {
    expect(databaseConnection(`${REMOTE}?sslmode=disable`, { NODE_ENV: 'production' }, quiet).ssl).toBeUndefined();
    expect(databaseConnection('postgresql://postgres@localhost:5432/x?sslmode=require', { NODE_ENV: 'development', DATABASE_SSL_CA: PEM }, quiet).ssl).toMatchObject({ rejectUnauthorized: true });
  });

  it('isProductionEnvironment', () => {
    expect(isProductionEnvironment({ NODE_ENV: 'production' })).toBe(true);
    expect(isProductionEnvironment({ VERCEL_ENV: 'production', NODE_ENV: 'test' })).toBe(true);
    expect(isProductionEnvironment({ NODE_ENV: 'development' })).toBe(false);
  });
});
