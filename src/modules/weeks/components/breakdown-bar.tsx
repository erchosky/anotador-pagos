'use client';

import { useState } from 'react';
import { cn } from '@/shared/ui';
import { SEGMENT_LABEL, type Segment, type SegmentKind } from '../breakdown';

const COLOR: Record<SegmentKind, string> = {
  paid: 'bg-positive',
  advance: 'bg-info',
  over: 'bg-accent',
  cancelled: 'bg-[repeating-linear-gradient(135deg,var(--border-strong)_0_3px,transparent_3px_6px)] ring-1 ring-inset ring-border-strong',
  missing: 'bg-border-strong',
};

/**
 * The installment as one bar of proportional segments (see `breakdown.ts`).
 * Hover, focus or tap a segment to read its exact amount and the days of the
 * payments behind it; the line under the bar says it (and a screen reader
 * hears it, `aria-live`). Each segment is a button at least a finger wide,
 * so a 1 € sliver can still be tapped.
 */
export function BreakdownBar({ segments, overdue = false }: { segments: Segment[]; overdue?: boolean }) {
  const [active, setActive] = useState<number | null>(null);
  if (segments.length === 0) return null;
  const shown = active === null ? null : segments[active] ?? null;

  return (
    // Above the card's full-size link, so a tap on the bar reads it instead of opening the installment.
    <div className="relative z-10 space-y-1" onMouseLeave={() => setActive(null)} data-testid="breakdown-bar">
      <div className="flex w-full gap-0.5" role="group" aria-label="Desglose de la cuota">
        {segments.map((segment, index) => (
          <button
            key={segment.kind}
            type="button"
            style={{ flex: `${segment.amount_minor} 1 0%` }}
            className="group flex h-6 min-w-3 items-center focus-visible:outline-offset-0"
            aria-label={segment.detail}
            aria-pressed={active === index}
            title={segment.detail}
            data-kind={segment.kind}
            onMouseEnter={() => setActive(index)}
            onFocus={() => setActive(index)}
            onBlur={() => setActive(null)}
            // A tap arrives after the emulated hover, so it shows the segment rather than toggling it off.
            onClick={() => setActive(index)}
          >
            <span
              className={cn(
                'block h-2.5 w-full transition-opacity',
                index === 0 && 'rounded-l-full',
                index === segments.length - 1 && 'rounded-r-full',
                segment.kind === 'missing' && overdue ? 'bg-danger' : COLOR[segment.kind],
                active !== null && active !== index && 'opacity-40',
              )}
            />
          </button>
        ))}
      </div>
      <p className="min-h-4 text-xs text-muted" aria-live="polite">
        {shown ? (
          <span className="font-medium text-text">{shown.detail}</span>
        ) : (
          <span className="flex flex-wrap gap-x-3 gap-y-0.5">
            {segments.map((segment) => (
              <span key={segment.kind} className="inline-flex items-center gap-1">
                <span
                  aria-hidden
                  className={cn('inline-block size-2 rounded-full', segment.kind === 'missing' && overdue ? 'bg-danger' : COLOR[segment.kind])}
                />
                {segment.kind === 'missing' && overdue ? 'Vencido' : SEGMENT_LABEL[segment.kind]}
              </span>
            ))}
          </span>
        )}
      </p>
    </div>
  );
}
