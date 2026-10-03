import { describe, expect, it } from 'vitest';
import { selectableMonthStarts, simulateRateChange } from './rate-simulation';

describe('monthly rate change simulation (0054)', () => {
  it('applies from the chosen month and splits it into four installments at the new rate', () => {
    const result = simulateRateChange({ currentRateMinor: 30000, proposedRateMinor: 40000, effectiveFrom: '2027-01-01', pauses: [] });
    expect(result.valid).toBe(true);
    expect(result.month).toBe('2027-01');
    expect(result.monthlyDifferenceMinor).toBe(10000);
    expect(result.installments.map((i) => `${i.starts_on}..${i.ends_on}=${i.amount_minor}`)).toEqual([
      '2027-01-01..2027-01-07=10000', '2027-01-08..2027-01-14=10000', '2027-01-15..2027-01-21=10000', '2027-01-22..2027-01-31=10000',
    ]);
  });

  it('splits cents deterministically so the month still adds up', () => {
    const result = simulateRateChange({ currentRateMinor: 30000, proposedRateMinor: 30001, effectiveFrom: '2027-02-01', pauses: [] });
    expect(result.installments.map((i) => i.amount_minor)).toEqual([7501, 7500, 7500, 7500]);
    expect(result.installments.reduce((sum, i) => sum + i.amount_minor, 0)).toBe(30001);
  });

  it('refuses a date that is not the first of a month, or no amount', () => {
    expect(simulateRateChange({ currentRateMinor: 30000, proposedRateMinor: 35000, effectiveFrom: '2026-10-15', pauses: [] }).valid).toBe(false);
    expect(simulateRateChange({ currentRateMinor: 30000, proposedRateMinor: 35000, effectiveFrom: '2026-02-30', pauses: [] }).valid).toBe(false);
    expect(simulateRateChange({ currentRateMinor: 30000, proposedRateMinor: null, effectiveFrom: '2026-10-01', pauses: [] }).valid).toBe(false);
  });

  it('leaves out installments that touch a pause', () => {
    const result = simulateRateChange({ currentRateMinor: 30000, proposedRateMinor: 36000, effectiveFrom: '2026-10-01', pauses: [{ starts_on: '2026-10-10', ends_on: '2026-10-13' }] });
    expect(result.installments.map((i) => i.starts_on)).toEqual(['2026-10-01', '2026-10-15', '2026-10-22']);
  });

  it('offers only months that have not started, starting with the next one', () => {
    expect(selectableMonthStarts('2026-09-17', 3)).toEqual(['2026-10-01', '2026-11-01', '2026-12-01']);
    // On the first day of a month, that month has started: the next one is offered.
    expect(selectableMonthStarts('2026-10-01', 1)[0]).toBe('2026-11-01');
    expect(selectableMonthStarts('2026-12-31', 2)).toEqual(['2027-01-01', '2027-02-01']);
  });
});
