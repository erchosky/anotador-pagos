import { describe, expect, it } from 'vitest';
import { dueOn, monthCoverage, paidThrough, shiftMonth, toneOf, type CoveragePeriod } from './coverage';

function week(starts: string, status: CoveragePeriod['status'], allocated: number, due = 7500): CoveragePeriod {
  const [y, m, d] = starts.split('-').map(Number) as [number, number, number];
  const end = new Date(Date.UTC(y, m - 1, d + 6));
  const ends_on = end.toISOString().slice(0, 10);
  return {
    id: `p-${starts}`,
    starts_on: starts,
    ends_on,
    month_key: `${ends_on.slice(0, 7)}-01`,
    amount_due_minor: due,
    allocated_minor: allocated,
    status,
    is_published: true,
  };
}

// September 2026: Mondays on 7, 14, 21, 28. The week 28/09 → 04/10 crosses into October.
const PERIODS: CoveragePeriod[] = [
  week('2026-08-31', 'PAID', 7500),
  week('2026-09-07', 'PAID', 7500),
  week('2026-09-14', 'PENDING', 0),
  week('2026-09-21', 'PARTIAL', 2500),
  week('2026-09-28', 'PAID', 7500),
];

describe('coverage · paid through', () => {
  it('stops at the first gap, whatever is paid later (§14.5)', () => {
    // Seen on 30 September: both unpaid weeks have ended.
    const result = paidThrough(PERIODS, '2026-09-30');
    expect(result.paidThrough).toBe('2026-09-13');
    expect(result.nextPending?.starts_on).toBe('2026-09-14');
    expect(result.outstandingMinor).toBe(7500 + 5000);
    expect(result.weeksDue).toBe(2);
    expect(result.weeks).toBe(5);
    expect(result.weeksPaid).toBe(3);
  });

  it('owes a week only once it has ended; the week in progress has a due date (0044)', () => {
    // Seen on Wednesday 16 September: 14–20 is in progress, 21–27 has not started.
    const result = paidThrough(PERIODS, '2026-09-16');
    expect(result.nextPending).toBeNull();
    expect(result.weeksDue).toBe(0);
    expect(result.outstandingMinor).toBe(0);
    expect(result.currentWeek?.starts_on).toBe('2026-09-14');
    expect(result.upcomingMinor).toBe(7500 + 5000);
    expect(dueOn(result.currentWeek!)).toBe('2026-09-21');

    // Monday 21: the week 14–20 ended yesterday and is owed from today.
    const monday = paidThrough(PERIODS, '2026-09-21');
    expect(monday.nextPending?.starts_on).toBe('2026-09-14');
    expect(monday.outstandingMinor).toBe(7500);
    expect(monday.currentWeek?.starts_on).toBe('2026-09-21');
  });

  it('is null when nothing is paid yet, and counts an overpaid week as covered', () => {
    expect(paidThrough([week('2026-09-07', 'PENDING', 0)], '2026-09-30').paidThrough).toBeNull();
    expect(paidThrough([week('2026-09-07', 'OVERPAID', 9000)], '2026-09-30').paidThrough).toBe('2026-09-13');
  });

  it('ignores voided weeks entirely', () => {
    const result = paidThrough([week('2026-09-07', 'PAID', 7500), week('2026-09-14', 'VOID', 0), week('2026-09-21', 'PAID', 7500)], '2026-09-30');
    expect(result.paidThrough).toBe('2026-09-27');
    expect(result.weeks).toBe(2);
  });
});

describe('coverage · days not charged (0059)', () => {
  it('an installment cancelled in full neither breaks nor extends the run of paid ones', () => {
    const periods = [
      week('2026-09-01', 'PAID', 7500),
      week('2026-09-08', 'CANCELLED', 0, 0),
      week('2026-09-15', 'PAID', 7500),
      week('2026-09-22', 'PENDING', 0),
    ];
    const result = paidThrough(periods, '2026-09-30');
    expect(result.paidThrough).toBe('2026-09-21');
    expect(result.weeks).toBe(3);
    expect(result.outstandingMinor).toBe(7500);
  });

  it('paints signed cancelled days as cancelled, whatever their installment owes', () => {
    const periods = [week('2026-09-15', 'PARTIAL', 1000, 6500), week('2026-09-22', 'PENDING', 0, 2500)];
    const grid = monthCoverage(periods, '2026-09', '2026-09-30', [
      { from: '2026-09-21', to: '2026-09-21' },
      { from: '2026-09-22', to: '2026-09-27' },
    ]);
    const tone = (date: string) => grid.weeks.flat().find((day) => day.date === date)?.tone;
    expect(tone('2026-09-20')).toBe('overdue');
    expect(tone('2026-09-21')).toBe('cancelled');
    expect(tone('2026-09-27')).toBe('cancelled');
    expect(tone('2026-09-28')).toBe('overdue');
  });
});

describe('coverage · month', () => {
  const september = monthCoverage(PERIODS, '2026-09', '2026-09-16');

  it('counts money once, under the month that contains the week end (BR-32)', () => {
    // 31/08–06/09, 07–13, 14–20, 21–27 report under September; 28/09–04/10 under October.
    expect(september.reporting.map((p) => p.starts_on)).toEqual(['2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21']);
    expect(september.dueMinor).toBe(4 * 7500);
    expect(september.paidMinor).toBe(7500 + 7500 + 2500);
    expect(september.pendingMinor).toBe(7500 + 5000);
    expect(september.coveragePercent).toBe(58);
  });

  it('shows a cross-month week on the days of both months without counting it twice', () => {
    const october = monthCoverage(PERIODS, '2026-10', '2026-09-16');
    expect(september.periods.map((p) => p.starts_on)).toContain('2026-09-28');
    expect(october.periods.map((p) => p.starts_on)).toEqual(['2026-09-28']);
    expect(october.reporting.map((p) => p.starts_on)).toEqual(['2026-09-28']);
    expect(september.dueMinor + october.dueMinor).toBe(5 * 7500);
  });

  it('lays out a Monday-first grid with the neighbours filled in', () => {
    expect(september.weeks).toHaveLength(5);
    expect(september.weeks[0]![0]!.date).toBe('2026-08-31');
    expect(september.weeks[0]![0]!.inMonth).toBe(false);
    expect(september.weeks[0]![1]!.date).toBe('2026-09-01');
    expect(september.weeks[4]![6]!.date).toBe('2026-10-04');
    expect(september.weeks.flat().find((d) => d.isToday)?.date).toBe('2026-09-16');
  });

  it('gives each day the tone of its week', () => {
    const byDate = new Map(september.weeks.flat().map((d) => [d.date, d.tone]));
    expect(byDate.get('2026-09-01')).toBe('paid');
    expect(byDate.get('2026-09-14')).toBe('pending');
    expect(byDate.get('2026-09-22')).toBe('partial');
    expect(byDate.get('2026-10-01')).toBe('paid');
  });

  it('distinguishes overdue, pending and future unpaid weeks by today', () => {
    const unpaid = week('2026-09-14', 'PENDING', 0);
    expect(toneOf(unpaid, '2026-09-25')).toBe('overdue');
    expect(toneOf(unpaid, '2026-09-16')).toBe('pending');
    expect(toneOf(unpaid, '2026-09-01')).toBe('future');
    expect(toneOf(null, '2026-09-01')).toBe('none');
    expect(toneOf(week('2026-09-14', 'OVERPAID', 9000), '2026-09-16')).toBe('overpaid');
  });

  it('never lets the excess of one week cover the next: A 150/75 + B 0/75 → due 150, paid 75, pending 75 (final QA §3)', () => {
    const month = monthCoverage([week('2026-11-02', 'OVERPAID', 15000), week('2026-11-09', 'PENDING', 0)], '2026-11', '2026-11-20');
    expect(month.dueMinor).toBe(15000);
    expect(month.paidMinor).toBe(7500);
    expect(month.pendingMinor).toBe(7500);
    expect(month.coveragePercent).toBe(50);
  });

  it('handles February and 31-day months', () => {
    const feb = monthCoverage([], '2028-02', '2028-02-10');
    expect(feb.weeks.flat().filter((d) => d.inMonth)).toHaveLength(29);
    const jan = monthCoverage([], '2027-01', '2027-01-10');
    expect(jan.weeks.flat().filter((d) => d.inMonth)).toHaveLength(31);
  });
});

describe('coverage · navigation', () => {
  it('shifts months across a year boundary', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  });
});
