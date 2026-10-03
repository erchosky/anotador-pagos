/**
 * A complete, deterministic inventory of a database's own schema, from the
 * catalogue — not from `pg_dump` — so two databases can be compared line by
 * line: the legacy chain (DB_A) against the canonical baseline (DB_B).
 *
 *   DATABASE_URL=postgresql://… pnpm tsx scripts/schema-inventory.ts > a.json
 *   pnpm tsx scripts/compare-database-schemas.ts a.json b.json
 *
 * Covers schemas, extensions, types (enums, domains, composites), tables
 * (columns, defaults, identity, generated, nullability), constraints (PK, FK
 * with actions, unique, check, exclusion), indexes (definition), views
 * (definition, security options), functions (identity signature, return
 * type, language, volatility, security, config, body hash), triggers, RLS
 * (enabled/forced, policies with roles, qual and check), grants on tables,
 * views, sequences and functions for the three API roles, sequences, cron
 * jobs and storage buckets when those schemas exist.
 *
 * Extension-owned objects are excluded: they belong to the extension, not to
 * the project. Object names are sorted so the output is stable.
 */

import { Client } from 'pg';
import { config } from 'dotenv';
import { databaseConnection } from '../src/shared/database/ssl';

config({ path: '.env.local', quiet: true });

const SCHEMAS = ['public', 'app'];
const ROLES = ['anon', 'authenticated', 'service_role'];

export interface Inventory {
  schemas: string[];
  extensions: Array<{ name: string; schema: string }>;
  types: Array<{ schema: string; name: string; kind: string; definition: string }>;
  tables: Array<{
    schema: string;
    name: string;
    rls_enabled: boolean;
    rls_forced: boolean;
    columns: Array<{ name: string; type: string; nullable: boolean; default: string | null; identity: string | null; generated: string | null }>;
    constraints: Array<{ name: string; type: string; definition: string }>;
    indexes: Array<{ name: string; definition: string }>;
    policies: Array<{ name: string; command: string; permissive: boolean; roles: string[]; using: string | null; check: string | null }>;
    triggers: Array<{ name: string; definition: string }>;
    grants: Record<string, string[]>;
    /** Column-level privileges that are not implied by a table-level one, e.g. `update (read_at)`. */
    column_grants: Record<string, string[]>;
  }>;
  views: Array<{ schema: string; name: string; definition: string; options: string[]; columns: string[]; grants: Record<string, string[]> }>;
  functions: Array<{
    schema: string;
    signature: string;
    returns: string;
    language: string;
    volatility: string;
    security: string;
    config: string[];
    body_sha256: string;
    grants: Record<string, boolean>;
    owner: string;
  }>;
  sequences: Array<{ schema: string; name: string; grants: Record<string, string[]> }>;
  cron: Array<{ jobname: string; schedule: string; command: string; active: boolean }>;
  buckets: Array<{ name: string; public: boolean }>;
}

export async function inventory(client: Client): Promise<Inventory> {
  const q = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) => (await client.query<T>(sql, values)).rows;
  const notExtension = `not exists (select 1 from pg_depend d where d.objid = %s and d.classid = %s::regclass and d.deptype = 'e')`;

  const schemas = (await q<{ n: string }>(`select nspname as n from pg_namespace where nspname = any($1) order by 1`, [SCHEMAS])).map((r) => r.n);
  const extensions = await q<{ name: string; schema: string }>(
    `select e.extname as name, n.nspname as schema from pg_extension e join pg_namespace n on n.oid = e.extnamespace order by 1`,
  );

  const types = await q<{ schema: string; name: string; kind: string; definition: string }>(
    `select n.nspname as schema, t.typname as name,
            case t.typtype when 'e' then 'enum' when 'd' then 'domain' when 'c' then 'composite' end as kind,
            case t.typtype
              when 'e' then (select string_agg(quote_literal(enumlabel), ', ' order by enumsortorder) from pg_enum where enumtypid = t.oid)
              when 'd' then format_type(t.typbasetype, t.typtypmod)
                        || coalesce(' ' || (select string_agg(pg_get_constraintdef(c.oid), ' ' order by c.conname) from pg_constraint c where c.contypid = t.oid), '')
                        || case when t.typnotnull then ' not null' else '' end
              when 'c' then (select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ', ' order by a.attnum)
                             from pg_attribute a where a.attrelid = t.typrelid and a.attnum > 0 and not a.attisdropped)
            end as definition
       from pg_type t join pg_namespace n on n.oid = t.typnamespace
      where n.nspname = any($1) and t.typtype in ('e', 'd', 'c')
        and not exists (select 1 from pg_class c where c.reltype = t.oid and c.relkind <> 'c')
        and ${notExtension.replace('%s', 't.oid').replace('%s', "'pg_type'")}
      order by 1, 2`,
    [SCHEMAS],
  );

  const tableRows = await q<{ schema: string; name: string; rls_enabled: boolean; rls_forced: boolean; oid: number }>(
    `select n.nspname as schema, c.relname as name, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced, c.oid
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = any($1) and c.relkind in ('r', 'p')
        and ${notExtension.replace('%s', 'c.oid').replace('%s', "'pg_class'")}
      order by 1, 2`,
    [SCHEMAS],
  );

  const grantsOf = async (schema: string, name: string): Promise<Record<string, string[]>> => {
    const rows = await q<{ grantee: string; privilege_type: string }>(
      `select grantee, privilege_type from information_schema.role_table_grants
        where table_schema = $1 and table_name = $2 and grantee = any($3) order by 1, 2`,
      [schema, name, ROLES],
    );
    const out: Record<string, string[]> = {};
    for (const r of rows) (out[r.grantee] ??= []).push(r.privilege_type);
    return out;
  };

  const tables: Inventory['tables'] = [];
  for (const t of tableRows) {
    const columns = await q<{ name: string; type: string; nullable: boolean; default: string | null; identity: string | null; generated: string | null }>(
      `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable,
              pg_get_expr(d.adbin, d.adrelid) as default,
              nullif(a.attidentity, '') as identity,
              case when a.attgenerated <> '' then pg_get_expr(d.adbin, d.adrelid) end as generated
         from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        where a.attrelid = $1 and a.attnum > 0 and not a.attisdropped order by a.attnum`,
      [t.oid],
    );
    const constraints = await q<{ name: string; type: string; definition: string }>(
      `select conname as name, contype as type, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = $1 order by conname`,
      [t.oid],
    );
    const indexes = await q<{ name: string; definition: string }>(
      `select indexname as name, indexdef as definition from pg_indexes where schemaname = $1 and tablename = $2 order by indexname`,
      [t.schema, t.name],
    );
    const policies = await q<{ name: string; command: string; permissive: boolean; roles: string[]; using: string | null; check: string | null }>(
      `select policyname as name, cmd as command, permissive = 'PERMISSIVE' as permissive, roles::text[] as roles, qual as using, with_check as check
         from pg_policies where schemaname = $1 and tablename = $2 order by policyname`,
      [t.schema, t.name],
    );
    const triggers = await q<{ name: string; definition: string }>(
      `select tgname as name, pg_get_triggerdef(oid) as definition from pg_trigger where tgrelid = $1 and not tgisinternal order by tgname`,
      [t.oid],
    );
    const grants = await grantsOf(t.schema, t.name);
    const columnRows = await q<{ grantee: string; privilege_type: string; column_name: string }>(
      `select grantee, privilege_type, column_name from information_schema.column_privileges
        where table_schema = $1 and table_name = $2 and grantee = any($3) order by 1, 2, 3`,
      [t.schema, t.name, ROLES],
    );
    const column_grants: Record<string, string[]> = {};
    for (const r of columnRows) {
      if ((grants[r.grantee] ?? []).includes(r.privilege_type)) continue;
      (column_grants[r.grantee] ??= []).push(`${r.privilege_type.toLowerCase()} (${r.column_name})`);
    }
    tables.push({ ...t, oid: undefined, columns, constraints, indexes, policies, triggers, grants, column_grants } as never);
  }

  const viewRows = await q<{ schema: string; name: string; definition: string; options: string[] | null; oid: number }>(
    `select n.nspname as schema, c.relname as name, pg_get_viewdef(c.oid, true) as definition, c.reloptions as options, c.oid
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = any($1) and c.relkind = 'v' order by 1, 2`,
    [SCHEMAS],
  );
  const views: Inventory['views'] = [];
  for (const v of viewRows) {
    const columns = (await q<{ n: string }>(`select attname as n from pg_attribute where attrelid = $1 and attnum > 0 and not attisdropped order by attnum`, [v.oid])).map((r) => r.n);
    views.push({ schema: v.schema, name: v.name, definition: v.definition.trim(), options: v.options ?? [], columns, grants: await grantsOf(v.schema, v.name) });
  }

  const functions = await q<Inventory['functions'][number]>(
    `select n.nspname as schema,
            p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as signature,
            pg_get_function_result(p.oid) as returns,
            l.lanname as language,
            case p.provolatile when 'i' then 'immutable' when 's' then 'stable' else 'volatile' end as volatility,
            case when p.prosecdef then 'definer' else 'invoker' end as security,
            coalesce(p.proconfig, '{}') as config,
            encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') as body_sha256,
            jsonb_build_object(
              'anon', has_function_privilege('anon', p.oid, 'execute'),
              'authenticated', has_function_privilege('authenticated', p.oid, 'execute'),
              'service_role', has_function_privilege('service_role', p.oid, 'execute'),
              'public', has_function_privilege('public', p.oid, 'execute')
            ) as grants,
            pg_get_userbyid(p.proowner) as owner
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
      where n.nspname = any($1)
        and ${notExtension.replace('%s', 'p.oid').replace('%s', "'pg_proc'")}
      order by 1, 2`,
    [SCHEMAS],
  );

  const sequenceRows = await q<{ schema: string; name: string }>(`select schemaname as schema, sequencename as name from pg_sequences where schemaname = any($1) order by 1, 2`, [SCHEMAS]);
  const sequences: Inventory['sequences'] = [];
  for (const s of sequenceRows) {
    const rows = await q<{ grantee: string; privilege_type: string }>(
      `select grantee, privilege_type from information_schema.role_usage_grants where object_schema = $1 and object_name = $2 and grantee = any($3) order by 1, 2`,
      [s.schema, s.name, ROLES],
    );
    const grants: Record<string, string[]> = {};
    for (const r of rows) (grants[r.grantee] ??= []).push(r.privilege_type);
    sequences.push({ ...s, grants });
  }

  const hasCron = (await q<{ n: string }>(`select 1 as n from pg_namespace where nspname = 'cron'`)).length > 0;
  const cron = hasCron ? await q<Inventory['cron'][number]>(`select jobname, schedule, command, active from cron.job order by jobname`) : [];
  const hasStorage = (await q<{ n: string }>(`select 1 as n from pg_tables where schemaname = 'storage' and tablename = 'buckets'`)).length > 0;
  const buckets = hasStorage ? await q<Inventory['buckets'][number]>(`select name, public from storage.buckets order by name`) : [];

  return { schemas, extensions, types, tables, views, functions, sequences, cron, buckets };
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not configured');
  const client = new Client(databaseConnection(url));
  await client.connect();
  try {
    process.stdout.write(JSON.stringify(await inventory(client), null, 2) + '\n');
  } finally {
    await client.end();
  }
}

if (process.argv[1]?.endsWith('schema-inventory.ts')) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(1);
  });
}
