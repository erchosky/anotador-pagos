import {
  addMonths,
  endOfMonth,
  startOfMonth,
  type DateOnly,
} from '@/shared/dates';

/**
 * Pure range maths, kept out of `queries.ts` so it can be unit tested without
 * pulling in the server-only database layer.
 */
export type RangeKey = 'mes' | 'anterior' | 'trimestre' | 'ano' | 'todo';

export interface DateRange {
  key: RangeKey;
  label: string;
  from: DateOnly;
  to: DateOnly;
}

export const RANGE_LABELS: Record<RangeKey, string> = {
  mes: 'Este mes',
  anterior: 'Mes anterior',
  trimestre: 'Últimos 3 meses',
  ano: 'Este año',
  todo: 'Todo',
};

/** Resolves a filter key into real dates in the workspace timezone (§108). */
export function resolveRange(key: RangeKey, today: DateOnly): DateRange {
  const label = RANGE_LABELS[key];

  switch (key) {
    case 'anterior': {
      const from = startOfMonth(addMonths(today, -1));
      return { key, label, from, to: endOfMonth(from) };
    }
    case 'trimestre':
      return { key, label, from: startOfMonth(addMonths(today, -2)), to: today };
    case 'ano':
      return { key, label, from: `${today.slice(0, 4)}-01-01`, to: today };
    case 'todo':
      return { key, label, from: '2000-01-01', to: today };
    case 'mes':
    default:
      return { key: 'mes', label: RANGE_LABELS.mes, from: startOfMonth(today), to: today };
  }
}
