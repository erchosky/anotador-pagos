import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIRST_FORWARD_MIGRATION, LATEST_MIGRATION, SCHEMA_VERSION } from './migrations';

describe('schema constants', () => {
  const forward = readdirSync(join(process.cwd(), 'supabase', 'migrations'))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const schema = readdirSync(join(process.cwd(), 'supabase', 'schema'))
    .filter((file) => file.endsWith('.sql'))
    .sort();

  it('name the last forward migration', () => {
    expect(forward.at(-1)?.replace(/\.sql$/, '')).toBe(LATEST_MIGRATION);
  });

  it('keep the forward migrations numbered without gaps from the first one kept', () => {
    const numbers = forward.map((file) => Number(file.slice(0, 4)));
    expect(numbers).toEqual(numbers.map((_, index) => FIRST_FORWARD_MIGRATION + index));
  });

  it('match the version the canonical schema declares', () => {
    const operations = readFileSync(join(process.cwd(), 'supabase', 'schema', schema.at(-1)!), 'utf8');
    expect(operations).toContain(`select '${SCHEMA_VERSION}';`);
  });

  it('keep the schema in ordered layers', () => {
    expect(schema.map((file) => file.slice(0, 2))).toEqual(schema.map((_, index) => String(index + 1).padStart(2, '0')));
  });
});
