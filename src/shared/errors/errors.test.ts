import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fromPostgresError, inInstallmentWords } from './errors';

/**
 * The interface says "cuota"; the database still says "semana" in the messages
 * its functions raise. One translation on the way out covers every message,
 * and this test is what keeps it covering them.
 */
describe('the word a SQL error reaches the screen with', () => {
  it('turns the database\'s week into the interface\'s installment', () => {
    const error = fromPostgresError({
      code: 'AP002',
      message: 'period_not_found|Una de las cuotas seleccionadas no existe.',
    });
    expect(error.code).toBe('NOT_FOUND');
    expect(error.message).toBe('Una de las cuotas seleccionadas no existe.');
  });

  it('leaves other words alone, "semanal" included', () => {
    expect(inInstallmentWords('Trabajo semanal de la semana pasada')).toBe('Trabajo semanal de la cuota pasada');
    expect(inInstallmentWords('Semanas y Semana')).toBe('Cuotas y Cuota');
  });

  it('keeps a PostgreSQL error generic: no constraint name reaches the user', () => {
    const error = fromPostgresError({ code: '23505', message: 'duplicate key value violates unique constraint "x"' });
    expect(error.message).not.toContain('constraint');
  });

  /**
   * Every message our own functions raise goes through the translation, so no
   * schema file may leave a "semana" that a person could read on a screen.
   */
  it('covers every message in supabase/schema', () => {
    const dir = join(process.cwd(), 'supabase', 'schema');
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.sql'))) {
      const sql = readFileSync(join(dir, file), 'utf8');
      for (const match of sql.matchAll(/raise exception '([a-z0-9_]+)\|([^']+)'/g)) {
        const translated = inInstallmentWords(match[2]!);
        if (/\bsemanas?\b/i.test(translated)) offenders.push(`${file}: ${match[2]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
