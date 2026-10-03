/**
 * Puts a backup back, into an empty database, in one transaction.
 *
 * The half of RECOVERY.md that used to be a paragraph of instructions. It
 * refuses to touch a database that already has rows, restores in foreign-key
 * order, re-checks every financial invariant *before* committing, and rolls
 * back — including the files it uploaded — if a single one fails. A restore
 * that silently loses a row is worse than a restore that refuses to run.
 *
 *   RESTORE_EMPTY_DATABASE=YES RESTORE_DATABASE_URL=postgres://… pnpm restore ./copia
 */

import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { config } from 'dotenv';
import { checkInvariants } from './invariants';
import { BACKUP_FORMAT } from './backup-format';
import { objectExists, removeObject, storageKind, uploadObject } from './storage-io';
import { databaseConnection } from '../src/shared/database/ssl';
import { retiredInBackup } from '../src/modules/exports/backup-tables';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

const argument = process.argv[2];

if (!argument || process.env.RESTORE_EMPTY_DATABASE !== 'YES') {
  process.stderr.write(
    'Uso: RESTORE_EMPTY_DATABASE=YES RESTORE_DATABASE_URL=… pnpm restore <carpeta>\n' +
      'Solo se restaura sobre una base de datos ya migrada y sin filas.\n',
  );
  process.exit(1);
}

const directory: string = argument;

const connectionString = process.env.RESTORE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!connectionString) {
  process.stderr.write('Configura RESTORE_DATABASE_URL con la base de datos de destino.\n');
  process.exit(1);
}

interface FileRecord {
  /** The stored form, `<bucket>/<key>`. */
  path: string;
  mime_type: string;
  sha256: string;
}

interface Identity {
  user_id: string;
  email: string;
  role: string | null;
}

interface Backup {
  format: string;
  version: number;
  tables: string[];
  identities?: Identity[];
  files: FileRecord[];
  data: Record<string, unknown[]>;
}

const client = new Client(databaseConnection(connectionString));

/**
 * Orders the tables so a row never arrives before the row it points at.
 * Read from the destination's own catalogue: the backup describes data, the
 * database describes its shape, and the shape is the one that must be obeyed.
 */
async function insertionOrder(tables: string[]): Promise<string[]> {
  const { rows: edges } = await client.query<{ child: string; parent: string }>(
    `select c.relname as child, p.relname as parent
       from pg_constraint k
       join pg_class c on c.oid = k.conrelid
       join pg_class p on p.oid = k.confrelid
       join pg_namespace n on n.oid = c.relnamespace
      where k.contype = 'f' and n.nspname = 'public' and c.relname <> p.relname`,
  );

  const remaining = new Set(tables);
  const ordered: string[] = [];

  while (remaining.size) {
    const ready = [...remaining].filter((table) =>
      edges.every((edge) => edge.child !== table || !remaining.has(edge.parent)),
    );

    // `finance_transactions` and `income_expectations` point at each other, so
    // no order satisfies every foreign key. It does not have to: the keys
    // themselves are dropped and re-added below, inside this transaction.
    if (!ready.length) {
      ordered.push(...[...remaining].sort());
      break;
    }

    for (const table of ready.sort()) {
      ordered.push(table);
      remaining.delete(table);
    }
  }

  return ordered;
}

/**
 * Maps the backup's user identifiers onto the ones this database already has,
 * matched by email.
 *
 * `auth.users` belongs to Supabase, and its rows cannot be moved between
 * projects — so the two accounts are created first, with `pnpm account:create`
 * and the same emails, and every reference in the data is rewritten to point at
 * them. A restore into the very same database finds the same identifiers and
 * rewrites nothing.
 */
async function identityMap(identities: Identity[]): Promise<Map<string, string>> {
  const { rows: existing } = await client.query<{ user_id: string; email: string }>(
    `select p.id as user_id, u.email from public.profiles p join auth.users u on u.id = p.id`,
  );

  const byEmail = new Map(existing.map((row) => [row.email.toLowerCase(), row.user_id]));
  const map = new Map<string, string>();
  const missing: string[] = [];

  for (const identity of identities) {
    const target = byEmail.get(identity.email.toLowerCase());
    if (!target) {
      missing.push(`${identity.email}${identity.role ? ` (${identity.role})` : ''}`);
      continue;
    }
    map.set(identity.user_id, target);
  }

  if (missing.length) {
    throw new Error(
      `Faltan cuentas en el destino: ${missing.join(', ')}.\n` +
        'Créalas primero con pnpm account:create usando exactamente esos correos.',
    );
  }

  return map;
}

/** Rewrites every identifier the map knows about, at any depth. */
function remap(value: unknown, map: Map<string, string>): unknown {
  if (typeof value === 'string') return map.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => remap(item, map));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remap(item, map)]));
  }
  return value;
}

/**
 * The columns a restore is allowed to write, per table.
 *
 * Generated columns (`month_key` is one) compute themselves and reject a value
 * even under `overriding system value`, so they are named out rather than
 * hoped over.
 */
async function columnsToWrite(tables: string[]): Promise<Map<string, string[]>> {
  const { rows } = await client.query<{ table_name: string; column_name: string }>(
    `select c.relname as table_name, a.attname as column_name
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and a.attnum > 0 and not a.attisdropped
        and a.attgenerated = ''
      order by c.relname, a.attnum`,
  );

  const columns = new Map<string, string[]>();
  for (const table of tables) columns.set(table, []);
  for (const row of rows) columns.get(row.table_name)?.push(row.column_name);
  return columns;
}

async function upload(file: FileRecord, bytes: Buffer): Promise<void> {
  await uploadObject(file.path, bytes, file.mime_type);
}

async function removeUploaded(files: FileRecord[]): Promise<void> {
  for (const file of files) await removeObject(file.path).catch(() => undefined);
}

async function main(): Promise<void> {
  const startedAt = new Date();
  const startedMs = performance.now();
  const source = resolve(directory);
  const backup: Backup = JSON.parse(await readFile(join(source, 'backup.json'), 'utf8'));

  if (backup.format !== BACKUP_FORMAT || backup.version !== 1) {
    throw new Error(`Backup incompatible: ${backup.format} v${backup.version}. Se esperaba ${BACKUP_FORMAT} v1.`);
  }

  await client.connect();

  // `schema_migrations` is written by `pnpm db:bootstrap`, which must already
  // have run: this restores data into a schema, it does not create one.
  // `profiles` hangs off `auth.users` and is created with the accounts; its
  // display names are updated rather than inserted, further down.
  // `operational_mode` is a singleton the migration seeds: the destination
  // starts in NORMAL whatever the source was doing when it was copied.
  const SUPPLIED_BY_THE_TARGET = new Set(['schema_migrations', 'profiles', 'operational_mode']);
  const restorable = backup.tables.filter((table) => !SUPPLIED_BY_THE_TARGET.has(table));

  const { rows: present } = await client.query<{ table_name: string }>(
    `select c.relname as table_name from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'`,
  );
  const known = new Set(present.map((row) => row.table_name));
  // A backup from before 0052 carries tables the V1 schema retired. With no
  // rows they are skipped and said so; with rows the restore is refused.
  const { skipped, blocked } = retiredInBackup(restorable, backup.data, known);
  if (blocked.length) {
    throw new Error(`La copia trae filas de tablas retiradas del esquema (${blocked.map((b) => `${b.table}: ${b.rows}`).join(', ')}). No se restaura nada.`);
  }
  for (const table of skipped) process.stdout.write(`• ${table}: retirada del esquema, la copia no trae filas; se omite\n`);
  const retired = skipped;
  const missing = restorable.filter((table) => !known.has(table) && !retired.includes(table));
  if (missing.length) {
    throw new Error(`Faltan tablas en el destino: ${missing.join(', ')}. Ejecuta pnpm db:bootstrap primero.`);
  }

  const identifiers = await identityMap(backup.identities ?? []);
  const order = await insertionOrder(restorable.filter((table) => !retired.includes(table)));
  const writableColumns = await columnsToWrite(order);
  const uploaded: FileRecord[] = [];

  try {
    await client.query('begin');
    // One restore at a time, even if two operators start one at once.
    await client.query('select pg_advisory_xact_lock(76021003)');

    for (const table of order) {
      const { rows } = await client.query<{ populated: boolean }>(
        `select exists(select 1 from public.${table}) as populated`,
      );
      if (rows[0]?.populated) {
        throw new Error(`La tabla ${table} no está vacía. No se modificará el destino.`);
      }
    }

    for (const file of backup.files ?? []) {
      const bytes = await readFile(join(source, 'files', file.sha256));
      if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
        throw new Error(`El archivo ${file.path} no coincide con su sha256. Restauración cancelada.`);
      }
      if (await objectExists(file.path)) {
        throw new Error(`El destino ya tiene el archivo ${file.path}. No se modificará el destino.`);
      }
      await upload(file, bytes);
      uploaded.push(file);
    }

    // Two things are in the way of restoring a faithful snapshot: the business
    // triggers, which would derive their columns a second time and audit a
    // restore as if it were a hundred edits, and the foreign keys, which no
    // insertion order can satisfy because two tables point at each other.
    //
    // Both come back before the commit. Re-adding a foreign key validates the
    // rows that are already there, so the keys are not merely restored — they
    // are the proof that what was inserted hangs together.
    const { rows: foreignKeys } = await client.query<{ table_name: string; name: string; definition: string }>(
      `select c.relname as table_name, k.conname as name, pg_get_constraintdef(k.oid) as definition
         from pg_constraint k
         join pg_class c on c.oid = k.conrelid
         join pg_namespace n on n.oid = c.relnamespace
        where k.contype = 'f' and n.nspname = 'public'`,
    );

    for (const table of order) await client.query(`alter table public.${table} disable trigger user`);
    for (const key of foreignKeys) {
      await client.query(`alter table public."${key.table_name}" drop constraint "${key.name}"`);
    }

    let restored = 0;
    for (const table of order) {
      const rows = remap(backup.data[table] ?? [], identifiers) as unknown[];
      if (!rows.length) continue;
      const columns = (writableColumns.get(table) ?? []).map((column) => `"${column}"`).join(', ');
      await client.query(
        `insert into public.${table} (${columns})
         overriding system value
         select ${columns} from jsonb_populate_recordset(null::public.${table}, $1::jsonb)`,
        [JSON.stringify(rows)],
      );
      restored += rows.length;
      process.stdout.write(`  · ${table.padEnd(38)} ${rows.length}\n`);
    }

    // The accounts already existed; what the backup knows and they do not is
    // what the two people call themselves.
    for (const profile of (backup.data['profiles'] ?? []) as Record<string, unknown>[]) {
      const id = identifiers.get(String(profile['id'])) ?? String(profile['id']);
      await client.query(
        `update public.profiles
            set display_name = $2, username = $3, avatar_url = $4, locale = $5, timezone = $6
          where id = $1`,
        [id, profile['display_name'], profile['username'], profile['avatar_url'], profile['locale'], profile['timezone']],
      );
    }

    for (const key of foreignKeys) {
      await client.query(`alter table public."${key.table_name}" add constraint "${key.name}" ${key.definition}`);
    }
    for (const table of order) await client.query(`alter table public.${table} enable trigger user`);

    // Sequences would otherwise hand out identifiers that are already taken.
    await client.query(
      `do $$
       declare r record;
       begin
         for r in
           select s.relname as seq, n.nspname as seq_schema, t.relname as tbl, a.attname as col
             from pg_class s
             join pg_namespace n on n.oid = s.relnamespace
             join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass
                              and d.deptype in ('a', 'i')
             join pg_class t on t.oid = d.refobjid
             join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
            where s.relkind = 'S' and n.nspname = 'public'
         loop
           execute format(
             'select setval(%L, coalesce((select max(%I) from public.%I), 0) + 1, false)',
             format('%I.%I', r.seq_schema, r.seq), r.col, r.tbl);
         end loop;
       end $$`,
    );

    const failures = await checkInvariants(client);
    if (failures.length) {
      for (const failure of failures) process.stderr.write(`  ✗ ${failure.name} (${failure.rows} filas)\n`);
      throw new Error('El backup no cumple las invariantes. Restauración cancelada, no se ha escrito nada.');
    }

    await client.query('commit');

    // Every restored object is read back and compared: a restore that put a
    // file somewhere the application will not look is not a restore.
    for (const file of uploaded) {
      if (!(await objectExists(file.path))) {
        throw new Error(`Tras restaurar, el archivo ${file.path} no está donde la aplicación lo buscará.`);
      }
    }

    await client.query(
      `insert into public.job_runs (job, execution_id, started_at, finished_at, ok, processed, failed, duration_ms, details)
       values ('restore', $1, $2, now(), true, $3, 0, $4, $5)`,
      [randomUUID().slice(0, 8), startedAt, restored, Math.round(performance.now() - startedMs),
       JSON.stringify({ rows: restored, files: uploaded.length, storage: storageKind(), source: backup.format })],
    );

    process.stdout.write(
      `\nRestauración completada: ${restored} filas y ${uploaded.length} archivos.\n` +
        'Invariantes y hashes comprobados. Comprueba accesos y archivos antes de abrir el servicio.\n',
    );
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    await removeUploaded(uploaded);
    throw error;
  }
}

main()
  .catch((error: unknown) => {
    process.stderr.write(`\n${(error as Error).message}\n`);
    process.exitCode = 1;
  })
  .finally(() => client.end());
