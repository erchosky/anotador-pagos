'use client';

import { useState } from 'react';
import { addDays, formatFullDate, installmentOf, isDateOnly, weekday, type DateOnly } from '@/shared/dates';
import { Chip, ChipRow } from './chip';
import { Input } from './field';

export interface DateRange {
  from: DateOnly;
  to: DateOnly;
}

/** «Hoy», «Esta cuota» y «Semana pasada» for a pair of dates, as of `today`. */
export function rangeShortcuts(today: DateOnly): Array<{ label: string; range: DateRange }> {
  const installment = installmentOf(today);
  const lastMonday = addDays(today, -(weekday(today) - 1) - 7);
  return [
    { label: 'Hoy', range: { from: today, to: today } },
    { label: 'Esta cuota', range: { from: installment.starts_on, to: installment.ends_on } },
    { label: 'Semana pasada', range: { from: lastMonday, to: addDays(lastMonday, 6) } },
  ];
}

/** «Hoy» and «Ayer» for a single date. */
export function dayShortcuts(today: DateOnly): Array<{ label: string; value: DateOnly }> {
  return [
    { label: 'Hoy', value: today },
    { label: 'Ayer', value: addDays(today, -1) },
  ];
}

/** Chips that fill a date range in one tap. */
export function RangeShortcuts({ today, value, onPick }: { today: DateOnly; value: DateRange; onPick: (range: DateRange) => void }) {
  return (
    <ChipRow wrap aria-label="Atajos de fechas">
      {rangeShortcuts(today).map((shortcut) => (
        <Chip
          key={shortcut.label}
          selected={shortcut.range.from === value.from && shortcut.range.to === value.to}
          onClick={() => onPick(shortcut.range)}
        >
          {shortcut.label}
        </Chip>
      ))}
    </ChipRow>
  );
}

/** Chips that fill a single date in one tap. */
export function DayShortcuts({ today, value, onPick }: { today: DateOnly; value: DateOnly; onPick: (value: DateOnly) => void }) {
  return (
    <ChipRow wrap aria-label="Atajos de fecha">
      {dayShortcuts(today).map((shortcut) => (
        <Chip key={shortcut.label} selected={shortcut.value === value} onClick={() => onPick(shortcut.value)}>
          {shortcut.label}
        </Chip>
      ))}
    </ChipRow>
  );
}

/**
 * The chosen date in words, under a native date input: the browser draws the
 * input in its own locale (08/26/2026 on an English system), this line always
 * says «martes, 26 de agosto de 2026».
 */
export function DateInWords({ value }: { value: string }) {
  if (!isDateOnly(value)) return null;
  return <p className="text-xs text-muted first-letter:uppercase">{formatFullDate(value)}</p>;
}

/**
 * A single date the way every form here asks for one: the native input, the
 * «Hoy / Ayer» chips and the date in words. Controlled when `value` is given,
 * otherwise it keeps its own state starting at `defaultValue`.
 */
export function DayInput({
  name,
  today,
  value,
  defaultValue,
  onValueChange,
  max,
  required,
  ...fieldProps
}: {
  name: string;
  today: DateOnly;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  max?: string;
  required?: boolean;
  id?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}) {
  const [own, setOwn] = useState(defaultValue ?? today);
  const current = value ?? own;
  const set = (next: string) => {
    if (value === undefined) setOwn(next);
    onValueChange?.(next);
  };
  return (
    <div className="space-y-1.5">
      <Input {...fieldProps} name={name} type="date" value={current} max={max} required={required} onChange={(event) => set(event.target.value)} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DateInWords value={current} />
        <DayShortcuts today={today} value={current} onPick={set} />
      </div>
    </div>
  );
}
