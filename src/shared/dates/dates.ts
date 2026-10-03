/**
 * Date handling.
 *
 * Billing periods are calendar dates, never instants: they are stored as
 * `YYYY-MM-DD` strings and manipulated as such, which removes a whole class of
 * timezone bugs (BUSINESS_RULES BR-30, spec §174–§177).
 *
 * "Now" is always resolved in the workspace timezone (Europe/Madrid), never in
 * the visitor's timezone.
 */

import { TZDate } from '@date-fns/tz';

export const WORKSPACE_TIMEZONE = 'Europe/Madrid';
export const LOCALE = 'es-ES';

/** `YYYY-MM-DD` */
export type DateOnly = string;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A real day in the calendar, not merely a string shaped like one.
 *
 * `Date.parse('2026-02-31T00:00:00Z')` succeeds — JavaScript rolls the overflow
 * forward to the 3rd of March — so parsing was never a check. A date the user
 * typed has to be compared against the month it claims to be in, which is what
 * the last line does: the parts survive the round trip only if the day exists.
 */
export function isDateOnly(value: unknown): value is DateOnly {
  if (typeof value !== 'string') return false;

  const parts = DATE_ONLY.exec(value);
  if (!parts) return false;

  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);

  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

export function assertDateOnly(value: string): DateOnly {
  if (!isDateOnly(value)) throw new TypeError(`Expected YYYY-MM-DD, received "${value}"`);
  return value;
}

/** Today in the workspace timezone. */
export function todayInWorkspace(now: Date = new Date(), timeZone = WORKSPACE_TIMEZONE): DateOnly {
  const zoned = new TZDate(now, timeZone);
  return toDateOnly(zoned.getFullYear(), zoned.getMonth() + 1, zoned.getDate());
}

/**
 * Noon of a calendar day in the workspace timezone, as an ISO instant.
 *
 * A payment's `paid_at` is a timestamp, but the OWNER only ever picks a day;
 * noon *in the workspace's own zone* is the instant that lands on that day
 * whatever the offset does that week (DST included), so the month, the week
 * and the closure that read `paid_at at time zone workspace` all agree with
 * the day on the form. `T12:00:00Z` happened to work for Madrid; this says
 * why.
 */
export function noonInWorkspace(date: DateOnly, timeZone = WORKSPACE_TIMEZONE): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(new TZDate(year, month - 1, day, 12, 0, 0, timeZone).getTime()).toISOString();
}

function toDateOnly(year: number, month: number, day: number): DateOnly {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Parses a date-only string into a UTC-noon Date, safe for arithmetic. */
function toUtc(date: DateOnly): Date {
  assertDateOnly(date);
  return new Date(`${date}T12:00:00.000Z`);
}

function fromUtc(value: Date): DateOnly {
  return toDateOnly(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
}

export function addDays(date: DateOnly, days: number): DateOnly {
  const value = toUtc(date);
  value.setUTCDate(value.getUTCDate() + days);
  return fromUtc(value);
}

export function addMonths(date: DateOnly, months: number): DateOnly {
  const value = toUtc(date);
  const day = value.getUTCDate();
  value.setUTCDate(1);
  value.setUTCMonth(value.getUTCMonth() + months);
  const lastDay = daysInMonth(value.getUTCFullYear(), value.getUTCMonth() + 1);
  value.setUTCDate(Math.min(day, lastDay));
  return fromUtc(value);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function differenceInDays(later: DateOnly, earlier: DateOnly): number {
  return Math.round((toUtc(later).getTime() - toUtc(earlier).getTime()) / 86_400_000);
}

/** ISO weekday, 1 = Monday … 7 = Sunday. Presentation only: periods do not depend on it. */
export function weekday(date: DateOnly): number {
  const day = toUtc(date).getUTCDay();
  return day === 0 ? 7 : day;
}

/* ------------------------------------------------------------------ */
/* Monthly installments (0054)                                         */
/* ------------------------------------------------------------------ */

/**
 * The agreement is an amount per calendar month, paid in four installments:
 *
 *   1 · days 1–7    2 · days 8–14    3 · days 15–21    4 · day 22 – end of month
 *
 * The fourth is 7 to 10 days long on purpose. No calendar week, no Monday,
 * no last month: any date in any year maps to exactly one installment. This
 * mirrors `app.installment_of` / `app.installment_bounds` /
 * `app.installment_amount` in SQL, and `dates.test.ts` holds the two to the
 * same answers.
 */
export interface InstallmentBounds {
  /** `YYYY-MM-01` of the month the installment belongs to. */
  month_key: DateOnly;
  /** 1..4 */
  index: number;
  starts_on: DateOnly;
  ends_on: DateOnly;
}

/** 1..4: which installment of its month a day falls in. */
export function installmentIndex(date: DateOnly): number {
  const day = Number(assertDateOnly(date).slice(8, 10));
  return Math.min(Math.floor((day - 1) / 7) + 1, 4);
}

/** The bounds of installment `index` (1..4) of the month containing `date`. */
export function installmentBounds(date: DateOnly, index: number): InstallmentBounds {
  if (!Number.isInteger(index) || index < 1 || index > 4) throw new RangeError(`Installment index out of range: ${index}`);
  const first = startOfMonth(date);
  const starts_on = addDays(first, (index - 1) * 7);
  const ends_on = index < 4 ? addDays(starts_on, 6) : endOfMonth(date);
  return { month_key: first, index, starts_on, ends_on };
}

/** The installment containing `date`, materialised or not. */
export function installmentOf(date: DateOnly): InstallmentBounds {
  return installmentBounds(date, installmentIndex(date));
}

/**
 * How a monthly amount (in minor units) splits into four installments:
 * `floor(amount / 4)` each, plus one cent for each of the first
 * `amount mod 4` installments. Deterministic; the four always add up to the
 * amount, so no cent is created or lost by rounding.
 */
export function installmentAmounts(monthlyMinor: number): [number, number, number, number] {
  if (!Number.isInteger(monthlyMinor) || monthlyMinor < 0) throw new RangeError(`Monthly amount must be a non-negative integer of minor units: ${monthlyMinor}`);
  const base = Math.floor(monthlyMinor / 4);
  const remainder = monthlyMinor % 4;
  return [1, 2, 3, 4].map((k) => base + (k <= remainder ? 1 : 0)) as [number, number, number, number];
}

/** The four installments of a month, with their amounts at the given monthly rate. */
export function installmentsOfMonth(month: MonthKey | DateOnly, monthlyMinor: number): (InstallmentBounds & { amount_minor: number })[] {
  const first = month.length === 7 ? monthStart(month) : startOfMonth(month);
  const amounts = installmentAmounts(monthlyMinor);
  return [1, 2, 3, 4].map((k) => ({ ...installmentBounds(first, k), amount_minor: amounts[k - 1]! }));
}

export function startOfMonth(date: DateOnly): DateOnly {
  return `${date.slice(0, 7)}-01`;
}

export function endOfMonth(date: DateOnly): DateOnly {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return toDateOnly(year, month, daysInMonth(year, month));
}

/** `YYYY-MM` */
export type MonthKey = string;

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * A real month, `YYYY-MM`, for query strings and form fields. Every page that
 * takes `?mes=` had its own copy of this test, and one of them accepted month
 * 13; this is the one definition.
 */
export function isMonthKey(value: unknown): value is MonthKey {
  return typeof value === 'string' && MONTH_KEY.test(value);
}

export function monthKeyOf(date: DateOnly): MonthKey {
  return date.slice(0, 7);
}

export function monthStart(month: MonthKey): DateOnly {
  return `${month}-01`;
}

export interface WeekRange {
  starts_on: DateOnly;
  ends_on: DateOnly;
}

/* ------------------------------------------------------------------ */
/* Presentation (es-ES, workspace timezone)                            */
/* ------------------------------------------------------------------ */

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(options);
  let cached = dateFormatters.get(key);
  if (!cached) {
    cached = new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', ...options });
    dateFormatters.set(key, cached);
  }
  return cached;
}

/** "26 ago" */
export function formatDayMonth(date: DateOnly): string {
  return dateFormatter({ day: 'numeric', month: 'short' }).format(toUtc(date)).replace('.', '');
}

/** "lunes 21 de septiembre" — a due date, weekday first. */
export function formatWeekdayDate(date: DateOnly): string {
  return dateFormatter({ weekday: 'long', day: 'numeric', month: 'long' }).format(toUtc(date));
}

/** "26 de agosto de 2026" */
export function formatLongDate(date: DateOnly): string {
  return dateFormatter({ day: 'numeric', month: 'long', year: 'numeric' }).format(toUtc(date));
}

/** "martes, 26 de agosto de 2026": the date a native date input may show as 08/26/2026. */
export function formatFullDate(date: DateOnly): string {
  return dateFormatter({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(toUtc(date));
}

/** "26 ago 2026": a date that fits a narrow column on a phone. */
export function formatCompactDate(date: DateOnly): string {
  return `${formatDayMonth(date)} ${date.slice(0, 4)}`;
}

/** "26/08/2026" */
export function formatShortDate(date: DateOnly): string {
  return dateFormatter({ day: '2-digit', month: '2-digit', year: 'numeric' }).format(toUtc(date));
}

/** "18 – 24 ago" or "31 ago – 6 sep" */
export function formatWeekRange(range: WeekRange): string {
  const sameMonth = range.starts_on.slice(0, 7) === range.ends_on.slice(0, 7);
  const start = sameMonth
    ? String(Number(range.starts_on.slice(8, 10)))
    : formatDayMonth(range.starts_on);
  return `${start} – ${formatDayMonth(range.ends_on)}`;
}

/** "agosto de 2026" */
export function formatMonth(month: MonthKey): string {
  return dateFormatter({ month: 'long', year: 'numeric' }).format(toUtc(monthStart(month)));
}

/**
 * "Agosto de 2026". Spanish capitalises only the first letter, so the CSS
 * `capitalize` utility (which capitalises every word) is wrong here.
 */
export function formatMonthTitle(month: MonthKey): string {
  const label = formatMonth(month);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** "ago" — a chart axis label. */
export function formatMonthShort(month: MonthKey): string {
  return dateFormatter({ month: 'short' }).format(toUtc(monthStart(month))).replace('.', '');
}

/** "AGOSTO" — for the dashboard hero. */
export function formatMonthUpper(month: MonthKey): string {
  return dateFormatter({ month: 'long' }).format(toUtc(monthStart(month))).toUpperCase();
}

/** Instant formatting always uses the workspace timezone (§176). */
export function formatDateTime(instant: Date | string, timeZone = WORKSPACE_TIMEZONE): string {
  const value = typeof instant === 'string' ? new Date(instant) : instant;
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value);
}

/** "hace 5 minutos", "ayer" — for activity feeds. */
export function formatRelative(instant: Date | string, now: Date = new Date()): string {
  const value = typeof instant === 'string' ? new Date(instant) : instant;
  const seconds = Math.round((value.getTime() - now.getTime()) / 1000);
  const relative = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' });
  const thresholds: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['second', 60],
    ['minute', 60],
    ['hour', 24],
    ['day', 7],
    ['week', 4.348],
    ['month', 12],
  ];
  let value2 = seconds;
  for (const [unit, limit] of thresholds) {
    if (Math.abs(value2) < limit) return relative.format(Math.round(value2), unit);
    value2 /= limit;
  }
  return relative.format(Math.round(value2), 'year');
}

/** How much of a payment's date is known (0041). */
export type DatePrecision = 'DAY' | 'MONTH';

export interface DatedPayment {
  paid_at: string;
  /** Missing on rows written before 0041 or on refunds: a real day. */
  date_precision?: DatePrecision | null;
}

/** Shown next to a month-only date, so a reader never takes the anchor for a fact. */
export const DAY_UNKNOWN_NOTE = 'Día exacto no disponible';

/**
 * The honest label of a payment's date: the day when it is known, only the
 * month when it is not. A month-only payment carries a `paid_at` anchor
 * inside its month for sorting; that anchor is never rendered as a day.
 *
 *   long   → "14 de agosto de 2026" · "Agosto de 2026"
 *   short  → "14/08/2026"           · "ago 2026"
 */
export function formatPaymentDate(
  payment: DatedPayment,
  timeZone = WORKSPACE_TIMEZONE,
  style: 'long' | 'short' | 'compact' = 'long',
): string {
  const day = dateOnlyOf(payment.paid_at, timeZone);
  if (payment.date_precision === 'MONTH') {
    if (style === 'long') return formatMonthTitle(monthKeyOf(day));
    return dateFormatter({ month: 'short', year: 'numeric' }).format(toUtc(monthStart(monthKeyOf(day)))).replace('.', '');
  }
  if (style === 'compact') return formatCompactDate(day);
  return style === 'long' ? formatLongDate(day) : formatShortDate(day);
}

/** The date part of an instant, in the workspace timezone. */
export function dateOnlyOf(instant: Date | string, timeZone = WORKSPACE_TIMEZONE): DateOnly {
  const value = typeof instant === 'string' ? new Date(instant) : instant;
  return todayInWorkspace(value, timeZone);
}

export interface DateRange {
  from: DateOnly;
  to: DateOnly;
}

export type DateRangeResult = { ok: true; range: DateRange } | { ok: false; message: string };

/**
 * Reads a `?desde=&hasta=` pair off a request.
 *
 * Both export routes had their own copy of this, each a bare regex that
 * accepted the 31st of February and said nothing about a range that runs
 * backwards. A wrong query string now produces a message the caller can turn
 * into a 400, rather than a silent fallback to a range nobody asked for.
 */
export function parseDateRange(
  from: string | null,
  to: string | null,
  fallback: DateRange,
): DateRangeResult {
  if (from !== null && !isDateOnly(from)) {
    return { ok: false, message: 'El parámetro «desde» no es una fecha válida (YYYY-MM-DD).' };
  }
  if (to !== null && !isDateOnly(to)) {
    return { ok: false, message: 'El parámetro «hasta» no es una fecha válida (YYYY-MM-DD).' };
  }

  const range = { from: from ?? fallback.from, to: to ?? fallback.to };

  if (range.from > range.to) {
    return { ok: false, message: 'La fecha final no puede ser anterior a la inicial.' };
  }

  return { ok: true, range };
}
