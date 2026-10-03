import { describe, expect, it } from 'vitest';
import { buildCsvText as buildCsv, csvCell } from './csv';

describe('csv cells', () => {
  it('neutralises text a spreadsheet would evaluate as a formula', () => {
    for (const dangerous of ['=HYPERLINK("x")', '+SUM(A1)', '-1+cmd', '@SUM(1)', '\tcalc', '\rcalc']) {
      const cell = csvCell(dangerous);
      expect(cell.startsWith(`"'`)).toBe(true);
      expect(cell).toContain(dangerous.replace(/"/g, '""'));
    }
  });

  it('leaves ordinary text and real numbers alone', () => {
    expect(csvCell('Compra en el súper')).toBe('Compra en el súper');
    expect(csvCell(-12.5)).toBe('-12,5');
    expect(csvCell(75)).toBe('75');
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('dice "hola"')).toBe('"dice ""hola"""');
  });

  it('never writes the word undefined', () => {
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(null)).toBe('');
    const csv = buildCsv(['a', 'b'], [[undefined, null]]);
    expect(csv).not.toContain('undefined');
    expect(csv).toContain('a;b\r\n;\r\n');
  });
});
