import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTIVITY_LABELS, activityLabel } from './labels';

const SCHEMA = join(process.cwd(), 'supabase', 'schema');

/** Every literal event type passed to `app.log_audit(workspace, '<type>', …)`, including both arms of a `case`. */
function eventTypesInSchema(): string[] {
  const found = new Set<string>();
  for (const file of readdirSync(SCHEMA).filter((name) => name.endsWith('.sql'))) {
    const sql = readFileSync(join(SCHEMA, file), 'utf8');
    for (const call of sql.matchAll(/log_audit\(\s*[^,]+,\s*(case[\s\S]*?end|'[a-z_.]+')/g)) {
      for (const literal of call[1]!.matchAll(/'([a-z_]+\.[a-z_]+)'/g)) found.add(literal[1]!);
    }
  }
  return [...found].sort();
}

describe('activity labels', () => {
  it('names every event the database writes', () => {
    const types = eventTypesInSchema();
    expect(types.length).toBeGreaterThan(30);
    expect(types.filter((type) => !(type in ACTIVITY_LABELS))).toEqual([]);
  });

  it('never shows a raw code, even for an unknown event', () => {
    expect(activityLabel('payment.created')).toBe('Pago registrado');
    expect(activityLabel('something.new_here')).toBe('Something new here');
  });
});
