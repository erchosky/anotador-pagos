import Link from 'next/link';
import { CalendarX2, Check, CircleDashed, Clock, MinusCircle, TrendingUp, TriangleAlert, type LucideIcon } from 'lucide-react';
import { formatWeekRange, formatWeekdayDate, type DateOnly } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import { Money, cn } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import { dueOn, installmentState, missingOf, STATE_LABEL, type InstallmentLike, type InstallmentState } from '../coverage';

/**
 * The installment, drawn the same way everywhere: an icon, a word and a
 * colour for its state, the days it covers, and what is left to pay on it.
 * Four of them in a row are the month (`InstallmentTimeline`); one on its
 * own is a list row (`InstallmentRow`). Money and time never share a word:
 * "Vencida" is time, "Parcial" is money, and the detail line carries the
 * other half.
 */
const STATE_STYLE: Record<InstallmentState, { icon: LucideIcon; className: string; dot: string }> = {
  paid: { icon: Check, className: 'bg-positive-soft text-positive', dot: 'bg-positive' },
  overpaid: { icon: TrendingUp, className: 'bg-info-soft text-info', dot: 'bg-info' },
  partial: { icon: Clock, className: 'bg-warning-soft text-warning', dot: 'bg-warning' },
  overdue: { icon: TriangleAlert, className: 'bg-danger-soft text-danger', dot: 'bg-danger' },
  current: { icon: CircleDashed, className: 'bg-accent-soft text-accent', dot: 'bg-accent' },
  future: { icon: CircleDashed, className: 'bg-surface-muted text-faint', dot: 'bg-border-strong' },
  void: { icon: MinusCircle, className: 'bg-surface-muted text-faint line-through', dot: 'bg-border' },
  cancelled: { icon: CalendarX2, className: 'bg-surface-muted text-muted', dot: 'bg-border-strong' },
};

/** The word a 70 px cell can hold. */
const SHORT_LABEL: Record<InstallmentState, string> = {
  paid: 'Pagada',
  overpaid: 'De más',
  partial: 'Parcial',
  overdue: 'Vencida',
  current: 'Actual',
  future: 'Futura',
  void: 'Anulada',
  cancelled: 'Cancelada',
};

export interface TimelineInstallment extends InstallmentLike {
  id: string;
}

/** The second line of a row: the half of the state the word does not carry. */
export function installmentDetail(period: InstallmentLike, state: InstallmentState): string | null {
  const missing = missingOf(period);
  switch (state) {
    case 'overdue':
      return period.allocated_minor > 0 ? `Pagado ${fmt(period.allocated_minor)} · faltan ${fmt(missing)}` : null;
    case 'partial':
      return `Pagado ${fmt(period.allocated_minor)} · faltan ${fmt(missing)}`;
    case 'current':
      return `Se paga el ${formatWeekdayDate(dueOn(period))}`;
    case 'overpaid':
      return `${fmt(period.allocated_minor - period.amount_due_minor)} de más`;
    default:
      return null;
  }
}

function fmt(minor: number): string {
  return formatMoney(minor);
}

export function InstallmentStateBadge({ state, className }: { state: InstallmentState; className?: string }) {
  const style = STATE_STYLE[state];
  const Icon = style.icon;
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', style.className, className)}>
      <Icon aria-hidden className="size-3" />
      {STATE_LABEL[state]}
    </span>
  );
}

/**
 * The month as four cells that fit 320 px: state icon, days, amount. The
 * current one is outlined so the eye lands on it before reading anything.
 */
export function InstallmentTimeline({
  installments,
  today,
  hrefBase,
  selectedId,
  onSelect,
  className,
}: {
  installments: TimelineInstallment[];
  today: DateOnly;
  /** `${hrefBase}/${id}` opens the installment; without it the cells are static or call `onSelect`. */
  hrefBase?: string;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  className?: string;
}) {
  if (installments.length === 0) return null;
  return (
    <ol
      // Four cells need about 80 px each; below that (a folded phone) the
      // month reads as two rows of two instead of four squeezed columns.
      className={cn('grid gap-1.5', installments.length >= 4 && 'grid-cols-2 min-[360px]:grid-cols-4', className)}
      style={installments.length >= 4 ? undefined : { gridTemplateColumns: `repeat(${installments.length}, minmax(0, 1fr))` }}
      aria-label="Cuotas del mes"
      data-testid="installment-timeline"
    >
      {installments.map((period) => {
        const state = installmentState(period, today);
        const style = STATE_STYLE[state];
        const Icon = style.icon;
        const missing = missingOf(period);
        const selected = selectedId === period.id;
        const body = (
          <>
            <span className={cn('inline-flex size-6 items-center justify-center rounded-full', style.className)}>
              <Icon aria-hidden className="size-3.5" />
            </span>
            <span className="block truncate text-2xs font-medium text-muted">{formatWeekRange(period)}</span>
            <span className="block text-xs font-semibold leading-tight">{SHORT_LABEL[state]}</span>
            <Money
              value={state === 'paid' || state === 'overpaid' ? period.amount_due_minor : missing}
              className={cn('block text-sm font-semibold', state === 'future' && 'text-muted')}
            />
          </>
        );
        const cellClass = cn(
          'flex w-full min-w-0 flex-col items-center gap-1 rounded-md border px-1 py-2 text-center transition-colors',
          state === 'current' || state === 'partial' ? 'border-accent bg-accent-soft/30' : 'border-border bg-surface',
          state === 'overdue' && 'border-danger/50',
          selected && 'ring-2 ring-accent',
          (hrefBase || onSelect) && 'hover:bg-surface-muted',
        );
        const label = `Cuota ${formatWeekRange(period)}: ${STATE_LABEL[state]}`;
        return (
          <li key={period.id} className="min-w-0">
            {hrefBase ? (
              <Link href={`${hrefBase}/${period.id}` as AppRoute} aria-label={label} className={cellClass}>
                {body}
              </Link>
            ) : onSelect ? (
              <button type="button" aria-label={label} aria-pressed={selected} onClick={() => onSelect(period.id)} className={cellClass}>
                {body}
              </button>
            ) : (
              <div aria-label={label} className={cellClass}>
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** One installment as a row: for lists, panels and allocation previews. */
export function InstallmentRow({
  installment,
  today,
  href,
  onClick,
  selected = false,
  trailing,
  className,
}: {
  installment: InstallmentLike & { id?: string };
  today: DateOnly;
  href?: string;
  onClick?: () => void;
  selected?: boolean;
  /** Something of the caller's on the right, instead of the amount. */
  trailing?: React.ReactNode;
  className?: string;
}) {
  const state = installmentState(installment, today);
  const style = STATE_STYLE[state];
  const Icon = style.icon;
  const detail = installmentDetail(installment, state);
  const missing = missingOf(installment);
  const content = (
    <>
      <span className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-full', style.className)}>
        <Icon aria-hidden className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium">{formatWeekRange(installment)}</span>
          <span className={cn('text-xs font-medium', style.className.split(' ').find((c) => c.startsWith('text-')))}>{STATE_LABEL[state]}</span>
        </span>
        {detail ? <span className="block text-xs text-muted">{detail}</span> : null}
      </span>
      {trailing ?? (
        <span className="text-right">
          <Money
            value={state === 'paid' || state === 'overpaid' ? installment.amount_due_minor : missing}
            className={cn('block text-sm font-semibold', state === 'future' && 'text-muted')}
          />
          {missing > 0 && installment.allocated_minor > 0 ? (
            <span className="block text-2xs text-faint">
              de <Money value={installment.amount_due_minor} />
            </span>
          ) : null}
        </span>
      )}
    </>
  );
  const rowClass = cn(
    'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left',
    (href || onClick) && 'transition-colors hover:bg-surface-muted',
    selected && 'ring-2 ring-accent',
    className,
  );
  if (href) {
    // A month of rows is a list, not a destination: prefetching every one of
    // them would fetch a dynamic page per installment for nothing.
    return (
      <Link href={href as AppRoute} prefetch={false} className={rowClass} data-state={state}>
        {content}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} aria-pressed={selected} className={rowClass} data-state={state}>
        {content}
      </button>
    );
  }
  return (
    <div className={rowClass} data-state={state}>
      {content}
    </div>
  );
}

/** The legend the timeline and the calendar share. */
export function InstallmentLegend({ states = ['paid', 'partial', 'current', 'overdue', 'future'] }: { states?: InstallmentState[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Leyenda">
      {states.map((state) => {
        const style = STATE_STYLE[state];
        const Icon = style.icon;
        return (
          <li key={state} className="inline-flex items-center gap-1.5">
            <span className={cn('inline-flex size-4 items-center justify-center rounded-xs', style.className)}>
              <Icon aria-hidden className="size-3" />
            </span>
            {STATE_LABEL[state]}
          </li>
        );
      })}
    </ul>
  );
}
