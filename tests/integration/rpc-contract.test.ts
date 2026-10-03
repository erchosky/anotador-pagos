import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asService } from '../helpers/db';

/**
 * The TypeScript side and the SQL side of every RPC agree (Phase 19).
 *
 * The application does not generate types from the database: it calls
 * functions by name with hand-typed rows. That leaves one drift that no
 * compiler catches — a migration changes a signature and a Server Action keeps
 * calling the old one, which fails only at runtime. This test reads every
 * `db.rpc('public.x', [...])` and `select public.x($1, …)` in `src/` and
 * `scripts/` and checks, against the migrated database, that the function
 * exists and accepts that many arguments. Reproducible in CI against the
 * ephemeral database, with no cloud project involved.
 */

function walk(directory: string, out: string[] = []): string[] {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      if (entry === 'node_modules' || entry.startsWith('.')) continue;
      walk(path, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(path);
    }
  }
  return out;
}

/** Counts the top-level elements of an array literal, ignoring nested brackets and strings. */
function countArrayItems(source: string, from: number): number | null {
  let depth = 0;
  let items = 0;
  let sawContent = false;
  let quote: string | null = null;
  for (let i = from; i < source.length; i += 1) {
    const char = source[i]!;
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      sawContent = true;
      continue;
    }
    if (char === '[' || char === '(' || char === '{') {
      depth += 1;
      if (depth > 1) sawContent = true;
      continue;
    }
    if (char === ']' || char === ')' || char === '}') {
      depth -= 1;
      if (depth === 0) return sawContent ? items + 1 : 0;
      continue;
    }
    if (depth === 1 && char === ',') {
      // A trailing comma before the closing bracket does not add an item.
      const rest = source.slice(i + 1).match(/^\s*[\]\)]/);
      if (!rest) items += 1;
      continue;
    }
    if (depth === 1 && !/\s/.test(char)) sawContent = true;
  }
  return null;
}

interface Call {
  file: string;
  name: string;
  args: number;
}

function collectCalls(): Call[] {
  const calls: Call[] = [];
  for (const file of [...walk(join(process.cwd(), 'src')), ...walk(join(process.cwd(), 'scripts'))]) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\.rpc(?:<[^>]*>)?\(\s*'public\.([a-z_]+)'\s*,\s*\[/g)) {
      const args = countArrayItems(source, match.index! + match[0].length - 1);
      if (args !== null) calls.push({ file, name: match[1]!, args });
    }
    for (const match of source.matchAll(/select\s+public\.([a-z_]+)\(/g)) {
      const args = countArrayItems(source, match.index! + match[0].length - 1);
      if (args !== null) calls.push({ file, name: match[1]!, args });
    }
  }
  return calls;
}

describe('RPC contract between TypeScript and SQL', () => {
  it('every function the code calls exists with a compatible number of arguments', async () => {
    const calls = collectCalls();
    expect(calls.length).toBeGreaterThan(40);

    const { rows } = await asService((c) =>
      c.query<{ name: string; args: number; required: number }>(
        `select p.proname as name, p.pronargs as args, p.pronargs - p.pronargdefaults as required
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'`,
      ),
    );
    const signatures = new Map<string, Array<{ args: number; required: number }>>();
    for (const row of rows) signatures.set(row.name, [...(signatures.get(row.name) ?? []), row]);

    const problems: string[] = [];
    for (const call of calls) {
      const candidates = signatures.get(call.name);
      if (!candidates) {
        problems.push(`${call.file}: public.${call.name} does not exist`);
        continue;
      }
      if (!candidates.some((s) => call.args >= s.required && call.args <= s.args)) {
        problems.push(
          `${call.file}: public.${call.name} called with ${call.args} argument(s); SQL accepts ${candidates.map((s) => `${s.required}–${s.args}`).join(' or ')}`,
        );
      }
    }
    expect(problems).toEqual([]);
  });
});
