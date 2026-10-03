/**
 * Money is always integer minor units (cents). See ADR-007.
 *
 * Nothing outside this module may do arithmetic on user-facing money strings,
 * and no floating point value ever reaches the database.
 */

export const CURRENCY = 'EUR' as const;

/** Integer amount in minor units. `7500` is 75,00 €. */
export type Minor = number;

export class MoneyParseError extends Error {
  constructor(public readonly input: string) {
    super(`Invalid money input: ${input}`);
    this.name = 'MoneyParseError';
  }
}

export function assertMinor(value: number, label = 'amount'): Minor {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${label} must be an integer number of minor units, received ${value}`);
  }
  return value;
}

/**
 * 75.5 -> 7550. Rounds half away from zero, which is what a person expects.
 *
 * `major * 100` is corrected through `toPrecision(15)` first: binary floats
 * represent 1.005 as 1.00499999…, and rounding that naively would silently lose
 * a cent (ADR-007).
 */
export function majorToMinor(major: number): Minor {
  if (!Number.isFinite(major)) throw new TypeError(`Cannot convert ${major} to minor units`);
  const scaled = Number((major * 100).toPrecision(15));
  const rounded = scaled < 0 ? -Math.round(-scaled) : Math.round(scaled);
  return assertMinor(rounded);
}

/** 7550 -> 75.5. Only for presentation and spreadsheet cells. */
export function minorToMajor(minor: Minor): number {
  assertMinor(minor);
  return minor / 100;
}

const SPANISH_MONEY = /^-?\d{1,3}(\.\d{3})*(,\d{1,2})?$|^-?\d+(,\d{1,2})?$|^-?\d+(\.\d{1,2})?$/;

/**
 * Parses what a Spanish keyboard produces: `75`, `75,5`, `75,50`, `1.234,56`,
 * and — because phone keyboards make it easy — `75.50`.
 * Returns minor units. Throws `MoneyParseError` on anything else.
 */
export function parseMoneyInput(raw: string): Minor {
  const input = raw.trim().replace(/\s|€/g, '');
  if (input === '') throw new MoneyParseError(raw);
  if (!SPANISH_MONEY.test(input)) throw new MoneyParseError(raw);

  let normalized: string;
  if (input.includes(',')) {
    normalized = input.replace(/\./g, '').replace(',', '.');
  } else if (/\.\d{3}(\.|$)/.test(input)) {
    // Dots used as thousands separators only.
    normalized = input.replace(/\./g, '');
  } else {
    normalized = input;
  }

  const value = Number(normalized);
  if (!Number.isFinite(value)) throw new MoneyParseError(raw);
  return majorToMinor(value);
}

export function tryParseMoneyInput(raw: string): { ok: true; value: Minor } | { ok: false } {
  try {
    return { ok: true, value: parseMoneyInput(raw) };
  } catch {
    return { ok: false };
  }
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify(options);
  let cached = formatters.get(key);
  if (!cached) {
    cached = new Intl.NumberFormat('es-ES', options);
    formatters.set(key, cached);
  }
  return cached;
}

export interface FormatMoneyOptions {
  /** Drop the currency symbol (for table columns that already have a header). */
  withSymbol?: boolean;
  /** Hide `,00` on round amounts — only for dense summaries, never for totals. */
  compactDecimals?: boolean;
  /** Always render an explicit `+`. */
  signDisplay?: 'auto' | 'always' | 'never';
}

/** 7500 -> "75,00 €" */
export function formatMoney(minor: Minor, options: FormatMoneyOptions = {}): string {
  const { withSymbol = true, compactDecimals = false, signDisplay = 'auto' } = options;
  assertMinor(minor);
  const major = minorToMajor(minor);
  const noDecimals = compactDecimals && minor % 100 === 0;

  return formatter({
    style: withSymbol ? 'currency' : 'decimal',
    currency: CURRENCY,
    minimumFractionDigits: noDecimals ? 0 : 2,
    maximumFractionDigits: noDecimals ? 0 : 2,
    signDisplay: signDisplay === 'never' ? 'never' : signDisplay === 'always' ? 'always' : 'auto',
  }).format(signDisplay === 'never' ? Math.abs(major) : major);
}

/**
 * A plain number in Spanish: 23.8 -> "23,8".
 *
 * Not money, but the same rule applies — a decimal point in the middle of a
 * Spanish sentence reads as a typo.
 */
export function formatNumber(value: number, maximumFractionDigits = 1): string {
  return formatter({ style: 'decimal', minimumFractionDigits: 0, maximumFractionDigits }).format(value);
}

/** Share of `part` over `total`, clamped to [0, 1]; 0 when total is 0. */
export function ratio(part: Minor, total: Minor): number {
  if (total === 0) return 0;
  return Math.min(1, Math.max(0, part / total));
}
