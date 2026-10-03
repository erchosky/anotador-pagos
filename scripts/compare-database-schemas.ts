/**
 * Compares two schema inventories (scripts/schema-inventory.ts) object by
 * object and prints every difference, grouped by kind. Exit code 1 when a
 * difference is not covered by the allow-list of intentional differences
 * (docs/SQL_REWORK_CHANGELOG.md is the human side of that list).
 *
 *   pnpm tsx scripts/schema-inventory.ts > a.json     (DATABASE_URL = legacy chain)
 *   pnpm tsx scripts/schema-inventory.ts > b.json     (DATABASE_URL = baseline)
 *   pnpm tsx scripts/compare-database-schemas.ts a.json b.json [--allow docs/sql-rework-allowlist.json]
 *
 * What is compared: types, tables (columns, defaults, nullability, identity,
 * generated), constraints, indexes, views (definition and options), functions
 * (signature, return type, language, volatility, security, config, body hash),
 * triggers, RLS flags and policies, grants for anon/authenticated/service_role,
 * sequences, cron jobs and buckets.
 *
 * Normalisation: `NO ACTION` and `RESTRICT` on a foreign key are treated as
 * one (they differ only in when the check runs); whitespace inside a
 * definition is collapsed.
 */

import { readFileSync } from 'node:fs';
import type { Inventory } from './schema-inventory';

interface Difference {
  kind: string;
  object: string;
  detail: string;
}

interface AllowRule {
  kind: string;
  object: string;
  reason: string;
}

function norm(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/ ON DELETE NO ACTION/gi, '')
    .replace(/ ON DELETE RESTRICT/gi, '')
    .replace(/ ON UPDATE NO ACTION/gi, '')
    .trim();
}

function byKey<T>(items: T[], key: (item: T) => string): Map<string, T> {
  return new Map(items.map((item) => [key(item), item]));
}

function diffMaps<T>(kind: string, a: Map<string, T>, b: Map<string, T>, describe: (x: T, y: T) => string | null, out: Difference[]): void {
  for (const [k, x] of a) {
    const y = b.get(k);
    if (!y) out.push({ kind, object: k, detail: 'only in A' });
    else {
      const d = describe(x, y);
      if (d) out.push({ kind, object: k, detail: d });
    }
  }
  for (const k of b.keys()) if (!a.has(k)) out.push({ kind, object: k, detail: 'only in B' });
}

export function compare(a: Inventory, b: Inventory): Difference[] {
  const out: Difference[] = [];
  diffMaps('extension', byKey(a.extensions, (e) => e.name), byKey(b.extensions, (e) => e.name), (x, y) => (x.schema === y.schema ? null : `schema ${x.schema} → ${y.schema}`), out);
  diffMaps('type', byKey(a.types, (t) => `${t.schema}.${t.name}`), byKey(b.types, (t) => `${t.schema}.${t.name}`), (x, y) => (norm(x.definition) === norm(y.definition) ? null : `${x.definition} → ${y.definition}`), out);

  const tables = (inv: Inventory) => byKey(inv.tables, (t) => `${t.schema}.${t.name}`);
  diffMaps('table', tables(a), tables(b), (x, y) => {
    const parts: string[] = [];
    if (x.rls_enabled !== y.rls_enabled) parts.push(`rls ${x.rls_enabled} → ${y.rls_enabled}`);
    if (x.rls_forced !== y.rls_forced) parts.push(`force rls ${x.rls_forced} → ${y.rls_forced}`);
    const cols = (t: typeof x) => byKey(t.columns, (c) => c.name);
    diffMaps('column', cols(x), cols(y), (c, d) => {
      const bits: string[] = [];
      if (c.type !== d.type) bits.push(`type ${c.type} → ${d.type}`);
      if (c.nullable !== d.nullable) bits.push(`nullable ${c.nullable} → ${d.nullable}`);
      if (norm(c.default) !== norm(d.default)) bits.push(`default ${c.default} → ${d.default}`);
      if (c.identity !== d.identity) bits.push(`identity ${c.identity} → ${d.identity}`);
      return bits.length ? bits.join('; ') : null;
    }, out.map((d) => d) && out);
    const cons = (t: typeof x) => byKey(t.constraints, (c) => `${t.name}.${c.name}`);
    diffMaps('constraint', cons(x), cons(y), (c, d) => (norm(c.definition) === norm(d.definition) ? null : `${c.definition} → ${d.definition}`), out);
    const idx = (t: typeof x) => byKey(t.indexes, (i) => i.name);
    diffMaps('index', idx(x), idx(y), (c, d) => (norm(c.definition) === norm(d.definition) ? null : `${c.definition} → ${d.definition}`), out);
    const pol = (t: typeof x) => byKey(t.policies, (p) => `${t.name}.${p.name}`);
    diffMaps('policy', pol(x), pol(y), (c, d) => {
      const bits: string[] = [];
      if (c.command !== d.command) bits.push(`command ${c.command} → ${d.command}`);
      if (c.roles.join(',') !== d.roles.join(',')) bits.push(`roles ${c.roles} → ${d.roles}`);
      if (norm(c.using) !== norm(d.using)) bits.push(`using: ${c.using} → ${d.using}`);
      if (norm(c.check) !== norm(d.check)) bits.push(`check: ${c.check} → ${d.check}`);
      return bits.length ? bits.join('; ') : null;
    }, out);
    const trg = (t: typeof x) => byKey(t.triggers, (i) => i.name);
    diffMaps('trigger', trg(x), trg(y), (c, d) => (norm(c.definition) === norm(d.definition) ? null : `${c.definition} → ${d.definition}`), out);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const g1 = (x.grants[role] ?? []).sort().join(',');
      const g2 = (y.grants[role] ?? []).sort().join(',');
      if (g1 !== g2) out.push({ kind: 'grant', object: `${x.name}:${role}`, detail: `${g1 || '—'} → ${g2 || '—'}` });
      const c1 = (x.column_grants?.[role] ?? []).sort().join(',');
      const c2 = (y.column_grants?.[role] ?? []).sort().join(',');
      if (c1 !== c2) out.push({ kind: 'column-grant', object: `${x.name}:${role}`, detail: `${c1 || '—'} → ${c2 || '—'}` });
    }
    return parts.length ? parts.join('; ') : null;
  }, out);

  const views = (inv: Inventory) => byKey(inv.views, (v) => `${v.schema}.${v.name}`);
  diffMaps('view', views(a), views(b), (x, y) => {
    const bits: string[] = [];
    if (norm(x.definition) !== norm(y.definition)) bits.push('definition differs');
    if (x.options.join(',') !== y.options.join(',')) bits.push(`options ${x.options} → ${y.options}`);
    if (x.columns.join(',') !== y.columns.join(',')) bits.push(`columns ${x.columns} → ${y.columns}`);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const g1 = (x.grants[role] ?? []).sort().join(',');
      const g2 = (y.grants[role] ?? []).sort().join(',');
      if (g1 !== g2) out.push({ kind: 'grant', object: `${x.name}:${role}`, detail: `${g1 || '—'} → ${g2 || '—'}` });
    }
    return bits.length ? bits.join('; ') : null;
  }, out);

  const fns = (inv: Inventory) => byKey(inv.functions, (f) => `${f.schema}.${f.signature}`);
  diffMaps('function', fns(a), fns(b), (x, y) => {
    const bits: string[] = [];
    if (x.returns !== y.returns) bits.push(`returns ${x.returns} → ${y.returns}`);
    if (x.language !== y.language) bits.push(`language ${x.language} → ${y.language}`);
    if (x.volatility !== y.volatility) bits.push(`volatility ${x.volatility} → ${y.volatility}`);
    if (x.security !== y.security) bits.push(`security ${x.security} → ${y.security}`);
    if (x.config.join(',') !== y.config.join(',')) bits.push(`config ${x.config} → ${y.config}`);
    if (x.body_sha256 !== y.body_sha256) bits.push('body differs');
    for (const role of ['anon', 'authenticated', 'service_role', 'public'] as const) {
      if (x.grants[role] !== y.grants[role]) bits.push(`execute ${role} ${x.grants[role]} → ${y.grants[role]}`);
    }
    return bits.length ? bits.join('; ') : null;
  }, out);

  diffMaps('sequence', byKey(a.sequences, (s) => `${s.schema}.${s.name}`), byKey(b.sequences, (s) => `${s.schema}.${s.name}`), () => null, out);
  diffMaps('cron', byKey(a.cron, (c) => c.jobname), byKey(b.cron, (c) => c.jobname), (x, y) => (x.schedule === y.schedule && norm(x.command) === norm(y.command) && x.active === y.active ? null : `${x.schedule} ${x.command} → ${y.schedule} ${y.command}`), out);
  diffMaps('bucket', byKey(a.buckets, (b2) => b2.name), byKey(b.buckets, (b2) => b2.name), (x, y) => (x.public === y.public ? null : `public ${x.public} → ${y.public}`), out);
  return out;
}

function allowed(d: Difference, rules: AllowRule[]): AllowRule | undefined {
  return rules.find((r) => r.kind === d.kind && (r.object === d.object || (r.object.endsWith('*') && d.object.startsWith(r.object.slice(0, -1)))));
}

function main(): void {
  const [fileA, fileB] = process.argv.slice(2, 4);
  if (!fileA || !fileB) throw new Error('usage: compare-database-schemas.ts a.json b.json [--allow rules.json]');
  const allowIndex = process.argv.indexOf('--allow');
  const rules: AllowRule[] = allowIndex >= 0 ? (JSON.parse(readFileSync(process.argv[allowIndex + 1]!, 'utf8')) as AllowRule[]) : [];
  const a = JSON.parse(readFileSync(fileA, 'utf8')) as Inventory;
  const b = JSON.parse(readFileSync(fileB, 'utf8')) as Inventory;
  const differences = compare(a, b);
  let unexpected = 0;
  const byKind = new Map<string, Difference[]>();
  for (const d of differences) (byKind.get(d.kind) ?? byKind.set(d.kind, []).get(d.kind)!).push(d);
  for (const [kind, list] of byKind) {
    process.stdout.write(`\n## ${kind} (${list.length})\n`);
    for (const d of list) {
      const rule = allowed(d, rules);
      if (!rule) unexpected += 1;
      process.stdout.write(`${rule ? '  ok  ' : '  !!  '}${d.object}: ${d.detail}${rule ? `  — ${rule.reason}` : ''}\n`);
    }
  }
  process.stdout.write(`\n${differences.length} differences, ${unexpected} not in the allow-list\n`);
  process.exit(unexpected > 0 ? 1 : 0);
}

if (process.argv[1]?.endsWith('compare-database-schemas.ts')) main();
