/**
 * A complete backup, from the terminal, that does not need this application to
 * read it back (RECOVERY.md §2).
 *
 * The in-app export already produces a ZIP the OWNER can open in a text editor,
 * but it carries only the *paths* of the attachments and signatures — the bytes
 * stay in Storage. This writes both: every row of every table, and every file,
 * checked against the `sha256` the database recorded for it. That is what
 * `pnpm restore` needs, and the difference between a copy of the numbers and a
 * copy of the evidence.
 *
 *   pnpm backup ./copia-2026-09-06
 *   pnpm backup ./copia --data-only     skip the files
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { config } from 'dotenv';
import { checkInvariants } from './invariants';
import { BACKUP_FORMAT } from './backup-format';
import { downloadObject, storageKind } from './storage-io';
import { databaseConnection } from '../src/shared/database/ssl';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

const dataOnly = process.argv.includes('--data-only');
const argument = process.argv[2];

if (!argument || argument.startsWith('--')) {
  process.stderr.write('Uso: pnpm backup <carpeta> [--data-only]\n');
  process.exit(1);
}

const directory: string = argument;

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  process.stderr.write('DATABASE_URL no está configurada.\n');
  process.exit(1);
}

const client = new Client(databaseConnection(connectionString));

interface FileRecord {
  kind: 'ATTACHMENT' | 'SIGNATURE';
  /** The stored form, `<bucket>/<key>`; split once, by storage-io. */
  path: string;
  size_bytes: number;
  mime_type: string;
  sha256: string | null;
}

async function main(): Promise<void> {
  const startedAt = new Date();
  const startedMs = performance.now();
  await client.connect();

  const destination = resolve(directory);
  await mkdir(destination, { recursive: true, mode: 0o700 });

  // Every base table in `public`, in a deterministic order. Reading the list
  // from the catalogue rather than from a hard-coded array means a migration
  // that adds a table cannot silently stop being backed up.
  const { rows: tables } = await client.query<{ table_name: string }>(
    `select c.relname as table_name
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
      order by c.relname`,
  );

  const failures = await checkInvariants(client);
  if (failures.length) {
    process.stderr.write('La base de datos de origen no cumple sus invariantes:\n');
    for (const failure of failures) process.stderr.write(`  ✗ ${failure.name} (${failure.rows})\n`);
    process.stderr.write('Se hace la copia igualmente, pero investiga esto antes de restaurarla.\n\n');
  }

  const data: Record<string, unknown[]> = {};
  let rowCount = 0;

  for (const { table_name: table } of tables) {
    // `row_to_json` renders bytea as `\x…`, which is exactly what
    // `jsonb_populate_recordset` reads back on the way in.
    const { rows } = await client.query<{ rows: unknown[] | null }>(
      `select coalesce(json_agg(t), '[]'::json) as rows from public.${table} t`,
    );
    data[table] = rows[0]?.rows ?? [];
    rowCount += data[table].length;
  }

  // Who these rows belong to, by email rather than by identifier. `auth.users`
  // is Supabase's table, not ours: a restore into another project cannot carry
  // its rows across, so it carries the *correspondence* instead and the target
  // supplies the identifiers it already has.
  const { rows: identities } = await client.query<{ user_id: string; email: string; role: string }>(
    `select p.id as user_id, u.email, m.role::text as role
       from public.profiles p
       join auth.users u on u.id = p.id
       left join public.memberships m on m.user_id = p.id and m.status = 'ACTIVE'
      order by u.email`,
  );

  // Every object the database knows about: files, their thumbnails, and the
  // signatures. Rows already purged (`deleted_at`) have no object to copy.
  const { rows: files } = await client.query<FileRecord>(
    `select 'ATTACHMENT' as kind, av.storage_path as path,
            av.size_bytes::int as size_bytes, av.mime_type, encode(av.sha256, 'hex') as sha256
       from public.attachment_versions av
      where av.deleted_at is null
      union all
     select 'ATTACHMENT', av.thumbnail_path, 0, 'image/*', null
       from public.attachment_versions av
      where av.deleted_at is null and av.thumbnail_path is not null
      union all
     select 'SIGNATURE', pc.signature_storage_path,
            pc.signature_size_bytes::int, pc.signature_mime_type, encode(pc.signature_sha256, 'hex')
       from public.payment_confirmations pc
      where pc.signature_storage_path is not null
      union all
     select 'SIGNATURE', dc.signature_storage_path,
            dc.signature_size_bytes::int, dc.signature_mime_type, encode(dc.signature_sha256, 'hex')
       from public.day_cancellations dc
      where dc.signature_storage_path is not null
      union all
     select 'ATTACHMENT', pn.proof_storage_path,
            pn.proof_size_bytes::int, pn.proof_mime_type, encode(pn.proof_sha256, 'hex')
       from public.payment_notices pn
      where pn.proof_storage_path is not null`,
  );

  const stored: FileRecord[] = [];

  if (!dataOnly) {
    await mkdir(join(destination, 'files'), { recursive: true, mode: 0o700 });

    for (const file of files) {
      const bytes = await downloadObject(file.path);
      const digest = createHash('sha256').update(bytes).digest('hex');

      if (file.sha256 && digest !== file.sha256) {
        throw new Error(`El archivo ${file.path} no coincide con su sha256 registrado. Copia cancelada.`);
      }
      if (file.size_bytes > 0 && bytes.length !== file.size_bytes) {
        throw new Error(`El archivo ${file.path} mide ${bytes.length} bytes y la base de datos registró ${file.size_bytes}. Copia cancelada.`);
      }

      // Named by hash: two rows pointing at the same bytes cost one file, and
      // the name itself is the proof of what it contains.
      await writeFile(join(destination, 'files', digest), bytes, { mode: 0o600 });
      stored.push({ ...file, sha256: digest, size_bytes: bytes.length });
      process.stdout.write(`  · ${file.path}\n`);
    }
  }

  const manifest = {
    format: BACKUP_FORMAT,
    version: 1,
    exported_at: new Date().toISOString(),
    note: 'Importes en unidades menores (céntimos). Contiene datos privados: consérvalo cifrado.',
    tables: tables.map((table) => table.table_name),
    identities,
    files: dataOnly ? [] : stored,
    files_omitted: dataOnly ? files.length : 0,
    data,
  };

  await writeFile(join(destination, 'backup.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });

  // The database keeps the date of its last copy, for `/salud`.
  await client.query(
    `insert into public.job_runs (job, execution_id, started_at, finished_at, ok, processed, failed, duration_ms, details)
     values ('backup', $1, $2, now(), true, $3, 0, $4, $5)`,
    [
      randomUUID().slice(0, 8),
      startedAt,
      rowCount,
      Math.round(performance.now() - startedMs),
      JSON.stringify({ tables: tables.length, rows: rowCount, files: stored.length, files_omitted: dataOnly ? files.length : 0, storage: storageKind(), invariant_failures: failures.length }),
    ],
  ).catch((error: unknown) => {
    process.stderr.write(`(no se ha podido anotar la copia en job_runs: ${(error as Error).message})\n`);
  });

  process.stdout.write(
    `\nCopia escrita en ${destination}\n` +
      `  ${tables.length} tablas · ${rowCount} filas · ${identities.length} identidades · ${stored.length} archivos comprobados` +
      `${dataOnly ? ` (${files.length} omitidos con --data-only)` : ''}\n` +
      `Restaurar: RESTORE_EMPTY_DATABASE=YES RESTORE_DATABASE_URL=… pnpm restore ${directory}\n`,
  );
}

main()
  .catch((error: unknown) => {
    process.stderr.write(`\n${(error as Error).message}\n`);
    process.exitCode = 1;
  })
  .finally(() => client.end());
