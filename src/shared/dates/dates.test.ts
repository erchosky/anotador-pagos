import { describe, expect, it } from 'vitest';
import {
  dateOnlyOf,
  noonInWorkspace,
  addDays,
  assertDateOnly,
  isDateOnly,
  parseDateRange,
  formatMonthTitle,
  addMonths,
  differenceInDays,
  endOfMonth,
  formatMonthShort,
  formatMonthUpper,
  formatWeekRange,
  isMonthKey,
  monthKeyOf,
  todayInWorkspace,
  weekday,
  installmentOf,
  installmentsOfMonth,
  installmentAmounts,
  installmentIndex,
} from './dates';

describe('day arithmetic', () => {
  it('knows the weekday, for presentation only', () => {
    expect(weekday('2026-08-24')).toBe(1);
    expect(weekday('2026-08-30')).toBe(7);
    expect(weekday('2026-09-01')).toBe(2); // the anchor is a Tuesday
  });

  it('crosses month and year boundaries', () => {
    expect(addDays('2026-08-31', 1)).toBe('2026-09-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(differenceInDays('2026-09-06', '2026-08-31')).toBe(6);
  });

  it('survives DST changes in Europe/Madrid', () => {
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29');
    expect(addDays('2026-10-24', 1)).toBe('2026-10-25');
  });
});

describe('monthly installments (0054)', () => {
  it('September 2026 is 1–7, 8–14, 15–21, 22–30; 31 Aug – 6 Sep never exists', () => {
    expect(installmentsOfMonth('2026-09', 30000).map((i) => [i.starts_on, i.ends_on, i.amount_minor])).toEqual([
      ['2026-09-01', '2026-09-07', 7500],
      ['2026-09-08', '2026-09-14', 7500],
      ['2026-09-15', '2026-09-21', 7500],
      ['2026-09-22', '2026-09-30', 7500],
    ]);
    expect(installmentOf('2026-08-31')).toEqual({ month_key: '2026-08-01', index: 4, starts_on: '2026-08-22', ends_on: '2026-08-31' });
  });

  it('February ends on the 28th, or the 29th in a leap year; 30- and 31-day months stretch the fourth', () => {
    expect(installmentOf('2027-02-25')).toMatchObject({ index: 4, starts_on: '2027-02-22', ends_on: '2027-02-28' });
    expect(installmentOf('2028-02-29')).toMatchObject({ index: 4, starts_on: '2028-02-22', ends_on: '2028-02-29' });
    expect(installmentOf('2026-04-30')).toMatchObject({ index: 4, starts_on: '2026-04-22', ends_on: '2026-04-30' });
    expect(installmentOf('2026-07-31')).toMatchObject({ index: 4, starts_on: '2026-07-22', ends_on: '2026-07-31' });
    expect(installmentOf('2026-10-25')).toMatchObject({ index: 4, starts_on: '2026-10-22', ends_on: '2026-10-31' }); // DST Sunday
  });

  it('the four installments of any month always add up to the monthly amount, cent by cent', () => {
    expect(installmentAmounts(30000)).toEqual([7500, 7500, 7500, 7500]);
    expect(installmentAmounts(30100)).toEqual([7525, 7525, 7525, 7525]);
    expect(installmentAmounts(30001)).toEqual([7501, 7500, 7500, 7500]);
    expect(installmentAmounts(30003)).toEqual([7501, 7501, 7501, 7500]);
    expect(installmentAmounts(40000)).toEqual([10000, 10000, 10000, 10000]);
    for (let minor = 0; minor < 1000; minor += 1) {
      expect(installmentAmounts(minor).reduce((a, b) => a + b, 0)).toBe(minor);
    }
  });

  it('every day of every month from 2026 to 2032 falls in exactly one installment, with no gap between them', () => {
    let day = '2026-01-01';
    let previousEnd: string | null = null;
    while (day <= '2032-12-31') {
      const inst = installmentOf(day);
      expect(inst.starts_on <= day && day <= inst.ends_on).toBe(true);
      expect(inst.month_key).toBe(`${day.slice(0, 7)}-01`);
      expect(differenceInDays(inst.ends_on, inst.starts_on)).toBeGreaterThanOrEqual(6);
      expect(differenceInDays(inst.ends_on, inst.starts_on)).toBeLessThanOrEqual(9);
      if (day === inst.starts_on && previousEnd) expect(day).toBe(addDays(previousEnd, 1));
      if (day === inst.ends_on) previousEnd = day;
      day = addDays(day, 1);
    }
    expect(installmentIndex('2030-03-29')).toBe(4);
    expect(installmentOf('2030-03-29')).toMatchObject({ starts_on: '2030-03-22', ends_on: '2030-03-31' });
  });
});

describe('presentation', () => {
  it('formats ranges compactly', () => {
    expect(formatWeekRange({ starts_on: '2026-08-18', ends_on: '2026-08-24' })).toBe('18 – 24 ago');
    expect(formatWeekRange({ starts_on: '2026-08-31', ends_on: '2026-09-06' })).toBe('31 ago – 6 sept');
    expect(formatMonthUpper('2026-08')).toBe('AGOSTO');
  });

  it('capitalises only the first letter of a month title (Spanish)', () => {
    expect(formatMonthTitle('2026-08')).toBe('Agosto de 2026');
    expect(formatMonthTitle('2027-01')).toBe('Enero de 2027');
  });
});

describe('workspace time', () => {
  it('resolves today in Europe/Madrid, not in the visitor timezone', () => {
    // 22:30 UTC on 25 Aug is already 26 Aug in Madrid (CEST, UTC+2).
    expect(todayInWorkspace(new Date('2026-08-25T22:30:00Z'))).toBe('2026-08-26');
    expect(todayInWorkspace(new Date('2026-01-15T23:30:00Z'))).toBe('2026-01-16');
    expect(todayInWorkspace(new Date('2026-08-26T10:00:00Z'))).toBe('2026-08-26');
  });
});

describe('month helpers', () => {
  it('handles month arithmetic and ends of month', () => {
    expect(endOfMonth('2026-02-10')).toBe('2026-02-28');
    expect(endOfMonth('2028-02-10')).toBe('2028-02-29');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(monthKeyOf('2026-08-31')).toBe('2026-08');
  });

  it('recognises a month key and nothing that only looks like one', () => {
    expect(isMonthKey('2026-09')).toBe(true);
    expect(isMonthKey('2026-13')).toBe(false);
    expect(isMonthKey('2026-00')).toBe(false);
    expect(isMonthKey('2026-9')).toBe(false);
    expect(isMonthKey('2026-09-01')).toBe(false);
    expect(isMonthKey(undefined)).toBe(false);
  });

  it('abbreviates a month for a chart axis', () => {
    expect(formatMonthShort('2026-01')).toBe('ene');
    expect(formatMonthShort('2026-09')).toBe('sept');
  });
});

describe('a date that does not exist', () => {
  /**
   * `Date.parse` accepted every one of these: JavaScript rolls an overflowing
   * day forward into the next month rather than refusing it, so the 31st of
   * February used to be a perfectly good date all the way into the database.
   */
  it.each(['2026-02-31', '2026-04-31', '2025-02-29', '2026-06-31', '2026-13-01', '2026-00-10', '2026-01-00'])(
    'rejects %s',
    (value) => {
      expect(isDateOnly(value)).toBe(false);
      expect(() => assertDateOnly(value)).toThrow();
    },
  );

  it.each(['2024-02-29', '2026-01-01', '2026-12-31', '2026-02-28', '2000-02-29'])('accepts %s', (value) => {
    expect(isDateOnly(value)).toBe(true);
    expect(assertDateOnly(value)).toBe(value);
  });

  it.each(['', '2026-1-1', '26-01-01', '2026/01/01', 'ayer', '2026-01-01T00:00:00Z', null, undefined, 20260101])(
    'rejects %o as a shape',
    (value) => {
      expect(isDateOnly(value)).toBe(false);
    },
  );
});

describe('a range that runs backwards', () => {
  const fallback = { from: '2026-01-01', to: '2026-12-31' };

  it('is refused rather than silently emptied', () => {
    const result = parseDateRange('2026-12-31', '2026-01-01', fallback);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/anterior/);
  });

  it('refuses a day that does not exist', () => {
    expect(parseDateRange('2026-02-31', '2026-03-01', fallback).ok).toBe(false);
    expect(parseDateRange('2026-01-01', '2026-04-31', fallback).ok).toBe(false);
  });

  it('falls back only where nothing was asked for', () => {
    const result = parseDateRange(null, '2026-06-30', fallback);
    expect(result).toEqual({ ok: true, range: { from: '2026-01-01', to: '2026-06-30' } });
  });

  it('accepts a single day', () => {
    expect(parseDateRange('2026-06-01', '2026-06-01', fallback)).toEqual({
      ok: true,
      range: { from: '2026-06-01', to: '2026-06-01' },
    });
  });
});

describe('noonInWorkspace', () => {
  it('lands on the chosen day in Europe/Madrid on both sides of each DST change', () => {
    for (const day of ['2026-03-28', '2026-03-29', '2026-03-30', '2026-10-24', '2026-10-25', '2026-10-26', '2026-12-31', '2026-01-01']) {
      const instant = noonInWorkspace(day as never);
      expect(dateOnlyOf(instant)).toBe(day);
      // Twelve o'clock local: +01:00 in winter, +02:00 in summer.
      expect(instant).toMatch(/T1[01]:00:00\.000Z$/);
    }
    expect(noonInWorkspace('2026-03-29' as never)).toBe('2026-03-29T10:00:00.000Z'); // CEST began at 02:00
    expect(noonInWorkspace('2026-10-25' as never)).toBe('2026-10-25T11:00:00.000Z'); // CET began at 03:00
  });

  it('respects another workspace timezone without touching Madrid', () => {
    expect(noonInWorkspace('2026-06-15' as never, 'Pacific/Kiritimati')).toBe('2026-06-14T22:00:00.000Z');
    expect(dateOnlyOf(noonInWorkspace('2026-06-15' as never, 'Pacific/Kiritimati'), 'Pacific/Kiritimati')).toBe('2026-06-15');
  });
});
