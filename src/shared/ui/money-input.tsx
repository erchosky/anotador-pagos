'use client';

import { useEffect, useRef, useState } from 'react';
import { formatMoney, tryParseMoneyInput, type Minor } from '@/shared/money';
import { Input } from './field';
import { cn } from './cn';

interface MoneyInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> {
  /** Minor units. */
  value: Minor | null;
  onValueChange: (value: Minor | null) => void;
}

function textFor(value: Minor | null): string {
  return value === null ? '' : formatMoney(value, { withSymbol: false });
}

/**
 * Accepts what a Spanish keyboard produces (`75`, `75,5`, `1.234,56`) and keeps
 * the parsed minor-unit value in sync. The raw text is preserved while typing so
 * the caret never jumps.
 *
 * When the parent changes `value` from outside — a preset, a "max" button, a
 * reset after submit — the text follows. It only follows when the new value is
 * not what the current text already means, so typing `75,5` is never rewritten
 * to `75,50` under the person's fingers, and there is no render loop: the
 * effect writes state only when it would actually change it.
 */
export function MoneyInput({ value, onValueChange, className, ...props }: MoneyInputProps) {
  const [text, setText] = useState(() => textFor(value));
  const lastEmitted = useRef<Minor | null>(value);

  useEffect(() => {
    if (value === lastEmitted.current) return;
    lastEmitted.current = value;
    setText(textFor(value));
  }, [value]);

  return (
    <div className="relative">
      <Input
        {...props}
        inputMode="decimal"
        autoComplete="off"
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          if (next.trim() === '') {
            lastEmitted.current = null;
            onValueChange(null);
            return;
          }
          const parsed = tryParseMoneyInput(next);
          lastEmitted.current = parsed.ok ? parsed.value : null;
          onValueChange(parsed.ok ? parsed.value : null);
        }}
        onBlur={(event) => {
          const parsed = tryParseMoneyInput(event.target.value);
          if (parsed.ok) setText(formatMoney(parsed.value, { withSymbol: false }));
          props.onBlur?.(event);
        }}
        className={cn('pr-9 text-right tabular', className)}
      />
      <span aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted">
        €
      </span>
    </div>
  );
}
