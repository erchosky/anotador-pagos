import 'server-only';

import { ZipArchive } from 'archiver';
import { query, type Session } from '@/shared/auth';
import type { QueryRunner } from '@/shared/database';
import type { StorageProvider } from '@/shared/storage/types';
import { minorToMajor } from '@/shared/money';
import { buildCsv } from './workbook';
import { BACKUP_TABLES } from './backup-tables';

/**
 * A backup the OWNER can read without this application: plain JSON, plain CSV
 * and a manifest of the files with their hashes. Restoring somewhere else must
 * never depend on us still existing (§117, INFRASTRUCTURE §5).
 */
const TABLES = BACKUP_TABLES;

/**
 * The one table that hangs off its parent rather than the workspace. Every
 * other table is read whole: a column list written by hand is a column list
 * that goes stale — the first backups after 0054 silently dropped the signed
 * extra (`base_amount_minor`, `extra_minor`, `total_minor`) that way.
 */
const CUSTOM_QUERIES: Partial<Record<(typeof TABLES)[number], string>> = {
  payment_confirmation_request_lines: `
    select l.*
      from public.payment_confirmation_request_lines l
      join public.payment_confirmation_requests r on r.id = l.request_id
     where r.workspace_id = $1
     order by l.request_id, l.position`,
};

/** Columns that never leave the database: a secret is not data to keep a copy of. */
export const BACKUP_OMITTED_COLUMNS: Partial<Record<(typeof TABLES)[number], readonly string[]>> = {
  payment_confirmation_requests: ['token_hash'],
};

/**
 * One row as the ZIP carries it: the omitted columns gone, and every `bytea`
 * (a signature or file hash) as hex, which reads better than an array of
 * bytes and is what the manifest already uses.
 */
export function serializeBackupRow(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const omitted = (BACKUP_OMITTED_COLUMNS as Record<string, readonly string[] | undefined>)[table] ?? [];
  const output: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(row)) {
    if (omitted.includes(column)) continue;
    output[column] = Buffer.isBuffer(value) ? value.toString('hex') : value;
  }
  return output;
}

/** One table, as the ZIP carries it, under the caller's own RLS. */
async function readTable(db: QueryRunner, table: (typeof TABLES)[number], workspaceId: string): Promise<Record<string, unknown>[]> {
  // Every table is workspace-scoped except `workspaces` and `profiles`,
  // which RLS already narrows to what this user may read.
  const scoped = table !== 'workspaces' && table !== 'profiles';
  const custom = CUSTOM_QUERIES[table];
  const rows = await db.query<Record<string, unknown>>(
    custom ?? (scoped ? `select * from public.${table} where workspace_id = $1` : `select * from public.${table}`),
    custom || scoped ? [workspaceId] : [],
  );
  return rows.map((row) => serializeBackupRow(table, row));
}

/** The rows of one table exactly as `buildBackup` writes them; for the test that holds the columns to the catalogue. */
export async function backupTableRows(session: Session, table: (typeof TABLES)[number]): Promise<Record<string, unknown>[]> {
  return query(session, (db) => readTable(db, table, session.workspaceId));
}

/**
 * Every stored object the rows point at: attachment versions and their
 * thumbnails, and the two kinds of hand-drawn signature. Only the scheduled
 * backup carries the bytes (`options.files`); the download button keeps the
 * light ZIP with the manifest, because a browser download of every image is
 * not what that button promises.
 */
function storedPaths(data: Record<string, unknown[]>): string[] {
  const paths = new Set<string>();
  for (const row of data['attachment_versions'] as Array<Record<string, unknown>>) {
    if (row['deleted_at']) continue;
    if (typeof row['storage_path'] === 'string') paths.add(row['storage_path']);
    if (typeof row['thumbnail_path'] === 'string') paths.add(row['thumbnail_path']);
  }
  for (const table of ['payment_confirmations', 'day_cancellations'] as const) {
    for (const row of data[table] as Array<Record<string, unknown>>) {
      if (typeof row['signature_storage_path'] === 'string') paths.add(row['signature_storage_path']);
    }
  }
  for (const row of data['payment_notices'] as Array<Record<string, unknown>>) {
    if (typeof row['proof_storage_path'] === 'string') paths.add(row['proof_storage_path']);
  }
  return [...paths].sort();
}

export async function buildBackup(session: Session, options: { files?: StorageProvider } = {}): Promise<Buffer> {
  const dump = await query(session, async (db) => {
    const data: Record<string, unknown[]> = {};

    for (const table of TABLES) {
      data[table] = await readTable(db, table, session.workspaceId);
    }

    const manifest = await db.query<{
      attachment_id: string;
      version_id: string;
      storage_path: string;
      original_filename: string;
      mime_type: string;
      size_bytes: number;
      sha256: string | null;
    }>(
      `select a.id as attachment_id, av.id as version_id, av.storage_path, av.original_filename,
              av.mime_type, av.size_bytes::int as size_bytes, encode(av.sha256, 'hex') as sha256
       from public.attachments a
       join public.attachment_versions av on av.attachment_id = a.id
       where a.workspace_id = $1 and av.deleted_at is null
       order by av.created_at`,
      [session.workspaceId],
    );

    return { data, manifest };
  });

  // archiver 8 exports the archive classes directly rather than a factory.
  const archive = new ZipArchive({ zlib: { level: 9 } });
  const chunks: Buffer[] = [];
  archive.on('data', (chunk: Buffer) => chunks.push(chunk));

  const finished = new Promise<void>((resolve, reject) => {
    archive.on('end', resolve);
    archive.on('error', reject);
  });

  archive.append(
    JSON.stringify(
      {
        exported_at: new Date().toISOString(),
        workspace_id: session.workspaceId,
        format: 'anotador-backup/1',
        note: 'Importes en unidades menores (céntimos). Los CSV están en euros.',
        tables: TABLES,
      },
      null,
      2,
    ),
    { name: 'README.json' },
  );

  for (const [table, rows] of Object.entries(dump.data)) {
    archive.append(JSON.stringify(rows, null, 2), { name: `data/${table}.json` });
  }

  archive.append(JSON.stringify(dump.manifest, null, 2), { name: 'attachments/manifest.json' });

  if (options.files) {
    // One object that cannot be read never costs the whole copy: it is named
    // in `files/missing.json` and the rest goes in.
    const missing: string[] = [];
    for (const path of storedPaths(dump.data)) {
      try {
        archive.append(await options.files.download(path), { name: `files/${path}` });
      } catch {
        missing.push(path);
      }
    }
    archive.append(JSON.stringify(missing, null, 2), { name: 'files/missing.json' });
  }

  // A couple of human-readable views, in euros, for opening in a spreadsheet.
  const transactions = dump.data['finance_transactions'] as Array<Record<string, unknown>>;
  archive.append(
    buildCsv(
      ['Fecha', 'Tipo', 'Descripción', 'Bruto', 'Comisión', 'Neto', 'Estado'],
      transactions.map((row) => [
        String(row['occurred_on']).slice(0, 10),
        String(row['type']),
        (row['description'] as string) ?? '',
        minorToMajor(Number(row['gross_amount_minor'])),
        minorToMajor(Number(row['fee_amount_minor'])),
        minorToMajor(Number(row['net_amount_minor'])),
        String(row['status']),
      ]),
    ),
    { name: 'csv/movimientos.csv' },
  );

  const payments = dump.data['payments'] as Array<Record<string, unknown>>;
  archive.append(
    buildCsv(
      ['Fecha', 'Tipo', 'Importe', 'Extra', 'Referencia', 'Estado'],
      payments.map((row) => [
        String(row['paid_at']).slice(0, 10),
        String(row['kind']),
        minorToMajor(Number(row['amount_minor'])),
        minorToMajor(Number(row['extra_minor'] ?? 0)),
        (row['reference'] as string) ?? '',
        String(row['status']),
      ]),
    ),
    { name: 'csv/pagos.csv' },
  );

  await archive.finalize();
  await finished;

  return Buffer.concat(chunks);
}
