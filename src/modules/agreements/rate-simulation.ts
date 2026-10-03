import { addMonths, installmentsOfMonth, isDateOnly, monthKeyOf, monthStart, startOfMonth, type DateOnly, type MonthKey } from '@/shared/dates';

/**
 * What a monthly rate change would do, before it is done (Feature G). Pure:
 * the same month grid and the same cent split the database applies
 * (`app.month_installments`, 0054). It changes nothing; the form does, on
 * explicit confirmation.
 */
export interface RateSimulationInput {
  currentRateMinor: number | null;
  proposedRateMinor: number | null;
  /** Must be the first day of a month. */
  effectiveFrom: string;
  /** Installments touching a pause are not billed and do not count. */
  pauses: Array<{ starts_on: DateOnly; ends_on: DateOnly }>;
}

export interface RateSimulation {
  valid: boolean;
  currentRateMinor: number;
  proposedRateMinor: number;
  monthlyDifferenceMinor: number;
  /** The first month priced anew. */
  month: MonthKey | null;
  /** Its four installments at the new rate (paused ones left out). */
  installments: Array<{ starts_on: DateOnly; ends_on: DateOnly; amount_minor: number }>;
}

function paused(starts: DateOnly, ends: DateOnly, pauses: RateSimulationInput['pauses']): boolean {
  return pauses.some((pause) => pause.starts_on <= ends && pause.ends_on >= starts);
}

/**
 * The months the OWNER may pick for a rate change: from the first month that
 * has not started, `count` of them. Nothing running or past.
 */
export function selectableMonthStarts(today: DateOnly, count = 12): DateOnly[] {
  const out: DateOnly[] = [];
  let month = addMonths(startOfMonth(today), 1);
  while (out.length < count) {
    out.push(month);
    month = addMonths(month, 1);
  }
  return out;
}

export function simulateRateChange(input: RateSimulationInput): RateSimulation {
  const current = input.currentRateMinor ?? 0;
  const proposed = input.proposedRateMinor ?? 0;
  const valid = isDateOnly(input.effectiveFrom) && proposed > 0 && input.effectiveFrom.endsWith('-01');
  if (!valid) {
    return { valid: false, currentRateMinor: current, proposedRateMinor: proposed, monthlyDifferenceMinor: proposed - current, month: null, installments: [] };
  }

  const month = monthKeyOf(input.effectiveFrom as DateOnly);
  const installments = installmentsOfMonth(monthStart(month), proposed)
    .filter((i) => !paused(i.starts_on, i.ends_on, input.pauses))
    .map((i) => ({ starts_on: i.starts_on, ends_on: i.ends_on, amount_minor: i.amount_minor }));

  return {
    valid: true,
    currentRateMinor: current,
    proposedRateMinor: proposed,
    monthlyDifferenceMinor: proposed - current,
    month,
    installments,
  };
}
