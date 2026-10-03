import { Money } from './money';
import type { Minor } from '@/shared/money';
import { cn } from './cn';

/** One hero number per screen; everything else is a small labelled pair. */
export function HeroMetric({
  label,
  value,
  caption,
  className,
}: {
  label: string;
  value: Minor;
  caption?: string;
  className?: string;
}) {
  return (
    <div className={cn('space-y-0.5', className)}>
      <p className="text-sm font-medium uppercase tracking-wide text-muted">{label}</p>
      <Money value={value} className="block text-3xl font-semibold leading-none tracking-tight" />
      {caption ? <p className="pt-1 text-sm text-muted">{caption}</p> : null}
    </div>
  );
}

export function Metric({
  label,
  value,
  tone = 'default',
  className,
}: {
  label: string;
  value: Minor;
  tone?: 'default' | 'positive' | 'warning' | 'muted';
  className?: string;
}) {
  const tones = {
    default: 'text-text',
    positive: 'text-positive',
    warning: 'text-warning',
    muted: 'text-muted',
  } as const;

  return (
    <div className={cn('space-y-0.5', className)}>
      <p className="text-xs text-muted">{label}</p>
      <Money value={value} className={cn('block text-md font-semibold', tones[tone])} />
    </div>
  );
}

export function ProgressBar({
  value,
  total,
  label,
  className,
}: {
  value: number;
  total: number;
  label?: string;
  className?: string;
}) {
  const percent = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;

  return (
    <div
      className={cn('space-y-1', className)}
      role="progressbar"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label ?? 'Progreso de cobro'}
    >
      <div className="h-2 w-full overflow-hidden rounded-full bg-surface-muted">
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-500"
          style={{ width: `${percent}%` }}
        />
      </div>
      {label ? (
        <p className="text-xs text-muted">
          {label} · {percent}%
        </p>
      ) : null}
    </div>
  );
}
