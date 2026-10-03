'use client';

import { useRouter } from 'next/navigation';
import { formatMonthTitle } from '@/shared/dates';
import { Select } from '@/shared/ui';
import { withParams } from '@/shared/ui/query-params';

/**
 * Month filter as a select: the chips only had room for six months, and the
 * seventh was unreachable. Choosing "Todos los meses" clears the filter.
 */
export function MonthPicker({
  months,
  value,
  pathname,
  params,
}: {
  months: string[];
  value: string;
  /** Where the filter lives; the other query parameters travel along untouched. */
  pathname: string;
  params: Record<string, string | undefined>;
}) {
  const router = useRouter();
  return (
    <label className="inline-flex items-center gap-2 text-sm text-muted">
      <span className="sr-only">Mes</span>
      <Select
        aria-label="Filtrar por mes"
        value={value}
        onChange={(event) => router.push(withParams(pathname, params, { mes: event.target.value || null }) as '/semanas')}
        className="h-11 w-auto rounded-full py-0 pl-3 pr-8 text-sm desk:h-8"
      >
        <option value="">Todos los meses</option>
        {months.map((month) => (
          <option key={month} value={month}>
            {formatMonthTitle(month)}
          </option>
        ))}
      </Select>
    </label>
  );
}
