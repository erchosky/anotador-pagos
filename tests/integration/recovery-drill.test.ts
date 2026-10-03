import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../scripts/db-bootstrap';
import { downloadObject, objectExists, removeObject } from '../../scripts/storage-io';
import { asService, asUser } from '../helpers/db';
import { registerAttachment, signatureTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';
import { filesystemStorage, verifyPathSignature } from '../../src/shared/storage/filesystem-storage';

/**
 * The recovery drill, with bytes (AUDIT_2026-09-15.md, Phase 1).
 *
 * A backup that copies rows and not evidence is a spreadsheet, not a backup.
 * This test builds a workspace with a real receipt and a real signature, runs
 * `pnpm backup`, destroys the objects and restores into an empty database,
 * then proves — byte for byte — that the files are back where the application
 * will look for them, that a signed URL can be issued for each, and that RLS
 * still decides who may see what.
 */

const source = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL!;
const sourceUrl = new URL(source);
const restoreName = `${sourceUrl.pathname.slice(1)}_restore`;
const restoreUrl = new URL(source);
restoreUrl.pathname = `/${restoreName}`;
const adminUrl = new URL(source);
adminUrl.pathname = '/postgres';

async function ensureRestoreDatabase(): Promise<void> {
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const { rows } = await admin.query('select 1 from pg_database where datname = $1', [restoreName]);
    if (rows.length === 0) await admin.query(`create database "${restoreName}"`);
  } finally {
    await admin.end();
  }
  await migrate({ reset: true, connectionString: restoreUrl.toString(), quiet: true });
}

function run(script: 'backup' | 'restore', directory: string, env: Record<string, string>): string {
  return execFileSync('pnpm', [script, directory], {
    cwd: process.cwd(),
    env: { ...process.env, ...env, NODE_ENV: 'test' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

interface Aggregates {
  payments: string;
  paid_minor: string;
  allocations: string;
  confirmations: string;
  attachment_versions: string;
  audit: string;
  ledger_minor: string;
}

const AGGREGATES = `
  select (select count(*)::text from public.payments) as payments,
         (select coalesce(sum(amount_minor), 0)::text from public.payments) as paid_minor,
         (select count(*)::text from public.payment_allocations) as allocations,
         (select count(*)::text from public.payment_confirmations) as confirmations,
         (select count(*)::text from public.attachment_versions where deleted_at is null) as attachment_versions,
         (select count(*)::text from public.audit_events) as audit,
         (select coalesce(sum(amount_minor), 0)::text from public.finance_entries) as ledger_minor`;

describe('recovery drill: database and storage, with real bytes', () => {
  let world: World;
  let directory: string;
  let receipt: { attachment_id: string; path: string; bytes: Buffer };
  let privateReceipt: { attachment_id: string; path: string; bytes: Buffer };
  let signaturePath: string;
  let signatureBytes: Buffer;
  let paymentId: string;
  let before: Aggregates;
  let restored: Client;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'anotador-drill-'));

    // 1–5 · workspace, payment, real receipts, real signature, hashes.
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const weekA = (await listPeriods(world))[0]!.billing_period_id as string;
    paymentId = await asUser(world.ownerId, async (c) => {
      const { rows } = await c.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r',
        [world.agreementId, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, JSON.stringify([{ billing_period_id: weekA, amount_minor: 7500 }])],
      );
      return rows[0]!.r.payment_id;
    });
    receipt = await registerAttachment(world, 'IMAGE', { filename: 'recibo.png' });
    privateReceipt = await registerAttachment(world, 'IMAGE', { filename: 'privado.png' });
    await asUser(world.ownerId, (c) => c.query('select public.link_attachment($1, $2, $3, true)', [receipt.attachment_id, 'PAYMENT', paymentId]));
    await asUser(world.ownerId, (c) => c.query('select public.link_attachment($1, $2, $3, false)', [privateReceipt.attachment_id, 'PAYMENT', paymentId]));

    const token = 'd'.repeat(40);
    await asUser(world.ownerId, (c) => c.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, token]));
    const signature = await signatureTicket(world, world.clientId);
    await asUser(world.clientId, (c) => c.query('select public.confirm_payment_request($1, $2)', [token, signature.ticketId]));
    signaturePath = signature.path;
    signatureBytes = signature.bytes;

    before = (await asService((c) => c.query<Aggregates>(AGGREGATES))).rows[0]!;

    // 6 · backup.
    run('backup', directory, { DATABASE_URL: source });

    // 7 · destroy: the objects go, the destination is an empty, migrated database.
    for (const path of [receipt.path, privateReceipt.path, signaturePath]) await removeObject(path);
    expect(await objectExists(receipt.path)).toBe(false);
    expect(await objectExists(signaturePath)).toBe(false);
    await ensureRestoreDatabase();

    // The destination supplies the identities, matched by email.
    restored = new Client({ connectionString: restoreUrl.toString() });
    await restored.connect();
    const { rows: identities } = await asService((c) =>
      c.query<{ id: string; email: string; display_name: string }>(
        'select u.id, u.email, p.display_name from auth.users u join public.profiles p on p.id = u.id',
      ),
    );
    for (const identity of identities) {
      await restored.query('insert into auth.users (id, email) values ($1, $2)', [identity.id, identity.email]);
      await restored.query('insert into public.profiles (id, display_name) values ($1, $2)', [identity.id, identity.display_name]);
    }

    // 8 · restore.
    run('restore', directory, { RESTORE_EMPTY_DATABASE: 'YES', RESTORE_DATABASE_URL: restoreUrl.toString(), DATABASE_URL: source });
  }, 180_000);

  afterAll(async () => {
    await restored?.end();
    rmSync(directory, { recursive: true, force: true });
  });

  it('9 · the data came back whole', async () => {
    const after = (await restored.query<Aggregates>(AGGREGATES)).rows[0]!;
    expect(after).toEqual(before);
    expect(Number(after.confirmations)).toBe(1);
    expect(Number(after.attachment_versions)).toBe(2);
    const drill = await restored.query<{ ok: boolean; details: { files: number } }>(`select ok, details from public.job_runs where job = 'restore'`);
    expect(drill.rows[0]!.ok).toBe(true);
    expect(drill.rows[0]!.details.files).toBe(3);
  });

  it('10–12 · every object exists again, downloads, and matches its sha256 byte for byte', async () => {
    for (const [path, bytes] of [
      [receipt.path, receipt.bytes],
      [privateReceipt.path, privateReceipt.bytes],
      [signaturePath, signatureBytes],
    ] as const) {
      expect(await objectExists(path)).toBe(true);
      const back = await downloadObject(path);
      expect(back.equals(bytes)).toBe(true);
      expect(createHash('sha256').update(back).digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));
    }
    // And the database's own record agrees with the bytes.
    const rows = await restored.query<{ path: string; sha256: string }>(
      `select storage_path as path, encode(sha256, 'hex') as sha256 from public.attachment_versions
       union all
       select signature_storage_path, encode(signature_sha256, 'hex') from public.payment_confirmations`,
    );
    for (const row of rows.rows) {
      expect(createHash('sha256').update(await downloadObject(row.path)).digest('hex')).toBe(row.sha256);
    }
  });

  it('13 · a signed URL can be issued for each restored object, and only a valid one is honoured', async () => {
    for (const path of [receipt.path, signaturePath]) {
      const url = await filesystemStorage.signedUrl(path, 300);
      const parsed = new URL(url, 'http://localhost');
      expect(parsed.pathname).toBe(`/api/archivos/${path}`);
      const exp = Number(parsed.searchParams.get('exp'));
      const sig = parsed.searchParams.get('sig') ?? '';
      expect(verifyPathSignature(path, exp, sig)).toBe(true);
      expect(verifyPathSignature(path.replace(/\.png$/, '.jpg'), exp, sig)).toBe(false);
      expect(verifyPathSignature(path, exp - 10 * 60 * 1000 - Date.now(), sig)).toBe(false);
    }
  });

  it('14 · RLS still decides: the CLIENT sees the shared receipt and never the private one or a stranger', async () => {
    const readableAs = async (userId: string, ids: string[]) => {
      await restored.query('begin');
      await restored.query("select set_config('role', 'authenticated', true)");
      await restored.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: 'authenticated' })]);
      const { rows } = await restored.query<{ attachment_id: string }>('select attachment_id from public.readable_attachments($1::uuid[])', [ids]);
      await restored.query('commit');
      await restored.query('reset role');
      return rows.map((r) => r.attachment_id).sort();
    };
    expect(await readableAs(world.clientId, [receipt.attachment_id, privateReceipt.attachment_id])).toEqual([receipt.attachment_id]);
    expect(await readableAs(world.ownerId, [receipt.attachment_id, privateReceipt.attachment_id])).toEqual([receipt.attachment_id, privateReceipt.attachment_id].sort());
    expect(await readableAs(randomUUID(), [receipt.attachment_id, privateReceipt.attachment_id])).toEqual([]);

    const rls = await restored.query<{ n: string }>(
      `select count(*)::text as n from pg_tables t where t.schemaname = 'public' and not t.rowsecurity`,
    );
    expect(rls.rows[0]!.n).toBe('0');
  });

  it('refuses to restore twice into the same database', () => {
    expect(() => run('restore', directory, { RESTORE_EMPTY_DATABASE: 'YES', RESTORE_DATABASE_URL: restoreUrl.toString(), DATABASE_URL: source })).toThrow(
      /no está vacía|ya tiene el archivo/,
    );
  });
});
