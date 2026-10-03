import { addDays, daysInMonth, monthStart, type DateOnly, type MonthKey } from '@/shared/dates';
import type { PeriodStatus } from '@/shared/ui';

/**
 * Coverage: which days of the relationship are paid for (§14).
 *
 * Everything here is derived from the installments and their live allocations —
 * the same rows the weeks screen reads — and nothing is stored. An installment
 * never crosses a month (0054): days 1–7, 8–14, 15–21 and 22–end, so a month's
 * four rows are exactly its obligation.
 */

export interface CoveragePeriod {
  id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  month_key: DateOnly;
  amount_due_minor: number;
  allocated_minor: number;
  status: PeriodStatus;
  is_published: boolean;
}

export type DayTone = 'paid' | 'partial' | 'overdue' | 'pending' | 'overpaid' | 'future' | 'cancelled' | 'none';

export interface CalendarDay {
  date: DateOnly;
  inMonth: boolean;
  isToday: boolean;
  period: CoveragePeriod | null;
  tone: DayTone;
}

export interface MonthCoverage {
  month: MonthKey;
  /** Periods that touch the month's days (an installment never crosses a month since 0054). */
  periods: CoveragePeriod[];
  /** Periods that report under this month (BR-32) — the ones the money is counted for. */
  reporting: CoveragePeriod[];
  dueMinor: number;
  paidMinor: number;
  pendingMinor: number;
  coveragePercent: number;
  weeks: CalendarDay[][];
}

export interface CoverageWeek {
  id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  due_minor: number;
  allocated_minor: number;
  outstanding_minor: number;
  status: PeriodStatus;
  /** The day the period becomes owed: the day after it ends (0044). */
  due_on: DateOnly;
}

/**
 * What `public.coverage_summary(agreement)` returns, for either role.
 * A week is owed once it has ended (0044): `outstanding_minor`, `weeks_due`
 * and `next_pending` cover ended, unpaid weeks; the week in progress is
 * `current_week` and its money is `upcoming_minor`, never a debt yet.
 */
export interface CoverageMonth {
  /** `YYYY-MM-01` */
  month: DateOnly;
  due_minor: number;
  paid_minor: number;
  outstanding_minor: number;
  installments: number;
  /** The monthly rate in force; null before the agreement. */
  rate_minor: number | null;
}

export interface CoverageSummary {
  today: DateOnly;
  weeks: number;
  weeks_paid: number;
  weeks_partial: number;
  weeks_due: number;
  paid_through: DateOnly | null;
  next_pending: CoverageWeek | null;
  current_week: CoverageWeek | null;
  /** The month in progress as one obligation (0054). */
  current_month: CoverageMonth | null;
  outstanding_minor: number;
  upcoming_minor: number;
  overpaid_minor: number;
  credit_minor: number;
}

export interface PaidThrough {
  paidThrough: DateOnly | null;
  /** The oldest ended, unpaid week. */
  nextPending: CoveragePeriod | null;
  /** The week in progress, when it is not paid yet. */
  currentWeek: CoveragePeriod | null;
  /** Money of ended, unpaid weeks: what is owed today. */
  outstandingMinor: number;
  /** Money of the current and future weeks: not owed yet. */
  upcomingMinor: number;
  weeks: number;
  weeksPaid: number;
  weeksDue: number;
}

/**
 * The one state of an installment the whole application shows, money × time
 * (docs/CUOTAS_SEMANTICA.md):
 *
 * - `paid` / `overpaid`: fully allocated, whenever it is.
 * - `overdue`: ended and not fully paid, partially paid or not.
 * - `partial`: in progress or ahead, with some money on it already.
 * - `current`: the installment today falls in, nothing paid yet; it is paid
 *   the day after it ends.
 * - `future`: has not started; part of the month's obligation, never a debt.
 */
export type InstallmentState = 'paid' | 'overpaid' | 'partial' | 'overdue' | 'current' | 'future' | 'void' | 'cancelled';

export interface InstallmentLike {
  starts_on: DateOnly;
  ends_on: DateOnly;
  amount_due_minor: number;
  allocated_minor: number;
  status: PeriodStatus;
}

export function installmentState(period: InstallmentLike, today: DateOnly): InstallmentState {
  switch (period.status) {
    case 'PAID':
      return 'paid';
    case 'OVERPAID':
      return 'overpaid';
    case 'VOID':
      return 'void';
    case 'CANCELLED':
      return 'cancelled';
    default:
      if (period.ends_on < today) return 'overdue';
      if (period.status === 'PARTIAL') return 'partial';
      return period.starts_on > today ? 'future' : 'current';
  }
}

export const STATE_LABEL: Record<InstallmentState, string> = {
  paid: 'Pagada',
  overpaid: 'Pagada de más',
  partial: 'Parcial',
  overdue: 'Vencida',
  current: 'Actual',
  future: 'Aún no ha empezado',
  void: 'Anulada',
  cancelled: 'Cancelada',
};

/** What is left to pay on the installment, never negative. */
export function missingOf(period: Pick<InstallmentLike, 'amount_due_minor' | 'allocated_minor'>): number {
  return Math.max(period.amount_due_minor - period.allocated_minor, 0);
}

const STATE_TONE: Record<InstallmentState, DayTone> = {
  paid: 'paid',
  overpaid: 'overpaid',
  partial: 'partial',
  overdue: 'overdue',
  current: 'pending',
  future: 'future',
  void: 'none',
  cancelled: 'cancelled',
};

export function toneOf(period: CoveragePeriod | null, today: DateOnly): DayTone {
  if (!period) return 'none';
  return STATE_TONE[installmentState(period, today)];
}

export const TONE_LABEL: Record<DayTone, string> = {
  paid: STATE_LABEL.paid,
  partial: STATE_LABEL.partial,
  overdue: STATE_LABEL.overdue,
  pending: STATE_LABEL.current,
  overpaid: STATE_LABEL.overpaid,
  future: STATE_LABEL.future,
  cancelled: 'Día cancelado',
  none: 'Sin cuota',
};

function periodOn(periods: CoveragePeriod[], date: DateOnly): CoveragePeriod | null {
  return periods.find((p) => p.status !== 'VOID' && p.starts_on <= date && date <= p.ends_on) ?? null;
}

/** Days not charged, signed by the CLIENT (0059): a closed range of dates. */
export interface CancelledDays {
  from: DateOnly;
  to: DateOnly;
}

/**
 * Monday-first grid of the month, with leading and trailing days of its
 * neighbours. A day inside signed cancelled days reads as cancelled whatever
 * its installment's money says: nothing is owed for it.
 */
export function monthCoverage(
  periods: CoveragePeriod[],
  month: MonthKey,
  today: DateOnly,
  cancelled: readonly CancelledDays[] = [],
): MonthCoverage {
  const first = monthStart(month);
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  const count = daysInMonth(year, monthNumber);
  const last = addDays(first, count - 1);

  const live = periods.filter((p) => p.status !== 'VOID');
  const touching = live.filter((p) => p.starts_on <= last && p.ends_on >= first);
  const reporting = live.filter((p) => p.month_key.slice(0, 7) === month);

  // Monday is 1 … Sunday 7 in the workspace's week (BR-30).
  const firstWeekday = ((new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
  const gridStart = addDays(first, -(firstWeekday - 1));
  const totalCells = Math.ceil((firstWeekday - 1 + count) / 7) * 7;

  const weeks: CalendarDay[][] = [];
  for (let index = 0; index < totalCells; index += 1) {
    const date = addDays(gridStart, index);
    const period = periodOn(touching, date);
    const day: CalendarDay = {
      date,
      inMonth: date >= first && date <= last,
      isToday: date === today,
      period,
      tone: period && cancelled.some((range) => range.from <= date && date <= range.to) ? 'cancelled' : toneOf(period, today),
    };
    if (index % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1]!.push(day);
  }

  const dueMinor = reporting.reduce((sum, p) => sum + p.amount_due_minor, 0);
  const paidMinor = reporting.reduce((sum, p) => sum + Math.min(p.allocated_minor, p.amount_due_minor), 0);

  return {
    month,
    periods: touching,
    reporting,
    dueMinor,
    paidMinor,
    pendingMinor: Math.max(dueMinor - paidMinor, 0),
    coveragePercent: dueMinor > 0 ? Math.round((paidMinor / dueMinor) * 100) : 0,
    weeks,
  };
}

/**
 * "Paid through" is the end of the unbroken run of paid weeks from the first
 * one. A paid week after a gap does not extend it: that would claim a week in
 * between is covered when it is not (§14.5).
 */
export function paidThrough(periods: CoveragePeriod[], today: DateOnly): PaidThrough {
  // An installment cancelled in full owes nothing and neither extends nor breaks the run (0059).
  const live = [...periods]
    .filter((p) => p.status !== 'VOID' && p.status !== 'CANCELLED')
    .sort((a, b) => a.starts_on.localeCompare(b.starts_on));
  let through: DateOnly | null = null;
  let nextPending: CoveragePeriod | null = null;
  let currentWeek: CoveragePeriod | null = null;
  let runOpen = true;
  let outstanding = 0;
  let upcoming = 0;
  let weeksPaid = 0;
  let weeksDue = 0;

  for (const period of live) {
    const paid = period.status === 'PAID' || period.status === 'OVERPAID';
    if (paid) {
      weeksPaid += 1;
      if (runOpen) through = period.ends_on;
      continue;
    }
    runOpen = false;
    const missing = Math.max(period.amount_due_minor - period.allocated_minor, 0);
    if (period.ends_on < today) {
      // Ended and unpaid: owed since the day after it ended.
      weeksDue += 1;
      outstanding += missing;
      nextPending ??= period;
    } else {
      upcoming += missing;
      if (!currentWeek && period.starts_on <= today) currentWeek = period;
    }
  }

  return { paidThrough: through, nextPending, currentWeek, outstandingMinor: outstanding, upcomingMinor: upcoming, weeks: live.length, weeksPaid, weeksDue };
}

/** "lunes 21 de septiembre" — the day a week's payment is expected. */
export function dueOn(period: { ends_on: DateOnly }): DateOnly {
  return addDays(period.ends_on, 1);
}

export function shiftMonth(month: MonthKey, delta: number): MonthKey {
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, monthNumber - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}
