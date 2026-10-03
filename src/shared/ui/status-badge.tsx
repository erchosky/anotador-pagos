import { CalendarX2, Check, CircleDashed, CircleSlash, Clock, TrendingUp } from 'lucide-react';
import { cn } from './cn';

export type PeriodStatus = 'PENDING' | 'PARTIAL' | 'PAID' | 'OVERPAID' | 'VOID' | 'CANCELLED';

/**
 * The money state of an installment. Status is never colour alone: an icon and
 * a word carry the meaning (§107). One criterion for the whole application:
 * `StatusBadge` for money states (an installment, a payment), plain `Badge` for
 * metadata (published, draft, historical, a count).
 */
const STATUS = {
  PAID: { label: 'Pagada', icon: Check, className: 'bg-positive-soft text-positive' },
  PARTIAL: { label: 'Parcial', icon: Clock, className: 'bg-warning-soft text-warning' },
  PENDING: { label: 'Pendiente', icon: CircleDashed, className: 'bg-surface-muted text-muted' },
  OVERPAID: { label: 'De más', icon: TrendingUp, className: 'bg-info-soft text-info' },
  VOID: { label: 'Anulada', icon: CircleSlash, className: 'bg-surface-muted text-faint line-through' },
  // Every day of it cancelled and signed (0059): nothing owed, nothing wrong.
  CANCELLED: { label: 'Cancelada', icon: CalendarX2, className: 'bg-surface-muted text-muted' },
} as const;

/** The same words the badge shows, for exports that have no badge to show. */
export const PERIOD_STATUS_LABELS: Record<PeriodStatus, string> = {
  PAID: STATUS.PAID.label,
  PARTIAL: STATUS.PARTIAL.label,
  PENDING: STATUS.PENDING.label,
  OVERPAID: STATUS.OVERPAID.label,
  VOID: STATUS.VOID.label,
  CANCELLED: STATUS.CANCELLED.label,
};

export function StatusBadge({ status, className }: { status: PeriodStatus; className?: string }) {
  const config = STATUS[status];
  const Icon = config.icon;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
        config.className,
        className,
      )}
    >
      <Icon aria-hidden className="size-3" />
      {config.label}
    </span>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'accent' | 'positive' | 'warning' | 'danger';
  className?: string;
}) {
  const tones = {
    neutral: 'bg-surface-muted text-muted',
    accent: 'bg-accent-soft text-accent',
    positive: 'bg-positive-soft text-positive',
    warning: 'bg-warning-soft text-warning',
    danger: 'bg-danger-soft text-danger',
  } as const;

  return (
    <span
      className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', tones[tone], className)}
    >
      {children}
    </span>
  );
}
