import { describe, expect, it } from 'vitest';
import { DAY_UNKNOWN_NOTE, formatPaymentDate } from './dates';

/** A month-only historical payment is never shown as the day its anchor sits on (fix pack §2). */
describe('formatPaymentDate', () => {
  const august = { paid_at: '2026-08-31T10:00:00+00:00', date_precision: 'MONTH' as const };

  it('shows only the month when only the month is known', () => {
    expect(formatPaymentDate(august, 'Europe/Madrid')).toBe('Agosto de 2026');
    expect(formatPaymentDate(august, 'Europe/Madrid', 'short')).toBe('ago 2026');
    expect(formatPaymentDate(august, 'Europe/Madrid')).not.toContain('31');
  });

  it('shows the day when it is known, and for rows without the flag', () => {
    expect(formatPaymentDate({ ...august, date_precision: 'DAY' }, 'Europe/Madrid')).toBe('31 de agosto de 2026');
    expect(formatPaymentDate({ paid_at: '2026-08-14T22:30:00+00:00' }, 'Europe/Madrid', 'short')).toBe('15/08/2026');
  });

  it('resolves the month in the workspace timezone, not UTC', () => {
    // 23:30 UTC on 31 July is already 1 August in Madrid.
    expect(formatPaymentDate({ paid_at: '2026-07-31T23:30:00+00:00', date_precision: 'MONTH' }, 'Europe/Madrid')).toBe('Agosto de 2026');
  });

  it('has a note to put next to a month-only date', () => {
    expect(DAY_UNKNOWN_NOTE).toBe('Día exacto no disponible');
  });
});
