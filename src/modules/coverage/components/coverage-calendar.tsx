'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarX2, Check, ChevronLeft, ChevronRight, CircleDashed, Clock, Info, Receipt, TrendingUp, TriangleAlert, X } from 'lucide-react';
import { formatLongDate, formatMonthTitle, formatShortDate, formatWeekRange, formatWeekdayDate, type DateOnly } from '@/shared/dates';
import { Button, Card, CardContent, Money, cn } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import { dueOn, installmentState, monthCoverage, paidThrough, shiftMonth, TONE_LABEL, type CoveragePeriod, type DayTone } from '../coverage';
import type { CoverageData } from '../queries';
import { InstallmentLegend, InstallmentRow, InstallmentStateBadge } from './installment-timeline';

const TONE_CLASS: Record<DayTone, string> = {
  paid: 'bg-positive-soft text-positive',
  overpaid: 'bg-info-soft text-info',
  partial: 'bg-warning-soft text-warning',
  overdue: 'bg-danger-soft text-danger',
  pending: 'bg-surface-muted text-text',
  future: 'bg-surface text-faint',
  cancelled: 'bg-surface-muted text-muted line-through',
  none: 'bg-transparent text-faint',
};

const TONE_ICON: Record<DayTone, typeof Check | null> = {
  paid: Check,
  overpaid: TrendingUp,
  partial: Clock,
  overdue: TriangleAlert,
  pending: CircleDashed,
  future: null,
  cancelled: CalendarX2,
  none: null,
};

const WEEKDAYS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

/** Plain strings: a Server Component hands these to the client, and functions cannot cross that line. */
export interface CalendarRoutes {
  /** `${weekBase}/${periodId}` opens the week. */
  weekBase: string;
  payments: string;
  /** `${recordPaymentBase}${periodId}` opens the payment form with the week preselected; absent for the CLIENT. */
  recordPaymentBase?: string;
  /** `${dayCancellationBase}/${id}` opens a ticket of days not charged. */
  dayCancellationBase: string;
}

/**
 * The coverage calendar (§11).
 *
 * A month of days, each painted with the state of the week it belongs to, a
 * summary that is derived from the same periods, and a panel for the selected
 * week. On a phone the grid gives way to a list of the month's weeks: a 7×6
 * grid of 40 px cells is not something a thumb can use.
 */
export function CoverageCalendar({
  data,
  month,
  today,
  basePath,
  routes,
}: {
  data: CoverageData;
  month: string;
  today: DateOnly;
  basePath: string;
  routes: CalendarRoutes;
}) {
  const signedCancellations = useMemo(() => data.cancelled.filter((entry) => entry.signed), [data.cancelled]);
  const coverage = useMemo(
    () => monthCoverage(data.periods, month, today, signedCancellations),
    [data.periods, month, today, signedCancellations],
  );
  const through = useMemo(() => paidThrough(data.periods, today), [data.periods, today]);
  const monthCancelledMinor = useMemo(() => {
    const reporting = new Set(coverage.reporting.map((period) => period.id));
    return signedCancellations
      .filter((entry) => reporting.has(entry.billing_period_id))
      .reduce((sum, entry) => sum + entry.amount_minor, 0);
  }, [coverage.reporting, signedCancellations]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = selectedId ? coverage.periods.find((p) => p.id === selectedId) ?? null : null;

  const previous = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const currentMonth = today.slice(0, 7);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="space-y-4">
        <Card>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <Button asChild variant="ghost" size="icon" aria-label={`Mes anterior: ${formatMonthTitle(previous)}`}>
                <Link href={`${basePath}?mes=${previous}` as AppRoute}>
                  <ChevronLeft aria-hidden />
                </Link>
              </Button>
              <h2 className="text-md font-semibold tracking-tight" aria-live="polite">
                {formatMonthTitle(month)}
              </h2>
              <div className="flex items-center gap-1">
                {month !== currentMonth ? (
                  <Button asChild variant="ghost" size="sm">
                    <Link href={`${basePath}?mes=${currentMonth}` as AppRoute}>Hoy</Link>
                  </Button>
                ) : null}
                <Button asChild variant="ghost" size="icon" aria-label={`Mes siguiente: ${formatMonthTitle(next)}`}>
                  <Link href={`${basePath}?mes=${next}` as AppRoute}>
                    <ChevronRight aria-hidden />
                  </Link>
                </Button>
              </div>
            </div>

            {/* Desktop: the grid. */}
            <div className="hidden md:block">
              <div className="grid grid-cols-7 gap-1 pb-1 text-center text-2xs font-medium uppercase tracking-wide text-muted">
                {WEEKDAYS.map((day) => (
                  <span key={day}>{day}</span>
                ))}
              </div>
              <div role="grid" aria-label={`Calendario de ${formatMonthTitle(month)}`} className="space-y-1">
                {coverage.weeks.map((week, index) => (
                  <div key={index} role="row" className="grid grid-cols-7 gap-1">
                    {week.map((day) => {
                      const Icon = TONE_ICON[day.tone];
                      const isSelected = day.period !== null && day.period.id === selectedId;
                      return (
                        <button
                          key={day.date}
                          type="button"
                          role="gridcell"
                          aria-selected={isSelected}
                          aria-label={`${formatLongDate(day.date)}: ${TONE_LABEL[day.tone]}`}
                          disabled={!day.period}
                          onClick={() => setSelectedId(day.period?.id ?? null)}
                          className={cn(
                            'relative flex h-12 flex-col items-center justify-center rounded-sm text-sm transition-colors',
                            TONE_CLASS[day.tone],
                            !day.inMonth && 'opacity-45',
                            day.period && 'hover:ring-2 hover:ring-accent/40',
                            isSelected && 'ring-2 ring-accent',
                            day.isToday && 'font-bold underline decoration-2 underline-offset-4',
                          )}
                        >
                          <span className="tabular">{Number(day.date.slice(8, 10))}</span>
                          {Icon ? <Icon aria-hidden className="size-3" /> : null}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            {/* The month's installments as rows: the four the month owes (always on phones; on wide screens under the grid). */}
            <ul aria-label={`Cuotas de ${formatMonthTitle(month)}`} data-testid="month-installments" className="space-y-1">
              {coverage.periods.length === 0 ? (
                <li className="py-6 text-center text-sm text-muted">No hay cuotas en este mes.</li>
              ) : null}
              {coverage.periods.map((period) => (
                <li key={period.id}>
                  <InstallmentRow
                    installment={period}
                    today={today}
                    selected={period.id === selectedId}
                    onClick={() => setSelectedId(period.id)}
                    className="border border-border"
                  />
                </li>
              ))}
            </ul>

            <InstallmentLegend states={['paid', 'partial', 'current', 'overdue', 'future', 'overpaid']} />
          </CardContent>
        </Card>

        {selected ? (
          <PeriodPanel
            period={selected}
            payments={data.paymentsByPeriod[selected.id] ?? []}
            cancellations={data.cancelled.filter((entry) => entry.billing_period_id === selected.id)}
            today={today}
            routes={routes}
            onClose={() => setSelectedId(null)}
          />
        ) : null}
      </div>

      <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <Card>
          <CardContent className="space-y-3">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">{formatMonthTitle(month)}</h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted">Cuotas del mes</dt>
              <dd className="text-right tabular">{coverage.reporting.length}</dd>
              <dt className="text-muted">Del mes</dt>
              <dd className="text-right">
                <Money value={coverage.dueMinor} />
              </dd>
              <dt className="text-muted">Pagado</dt>
              <dd className="text-right text-positive">
                <Money value={coverage.paidMinor} />
              </dd>
              <dt className="text-muted">Pendiente</dt>
              <dd className={cn('text-right', coverage.pendingMinor > 0 ? 'text-warning' : 'text-muted')}>
                <Money value={coverage.pendingMinor} />
              </dd>
              {monthCancelledMinor > 0 ? (
                <>
                  <dt className="text-muted">Días cancelados</dt>
                  <dd className="text-right text-muted">
                    <Money value={monthCancelledMinor} />
                  </dd>
                </>
              ) : null}
            </dl>
            <div
              role="progressbar"
              aria-valuenow={coverage.coveragePercent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Pagado del mes"
              className="space-y-1"
            >
              <div className="h-2 overflow-hidden rounded-full bg-surface-muted">
                <div className="h-full rounded-full bg-positive" style={{ width: `${coverage.coveragePercent}%` }} />
              </div>
              <p className="text-xs text-muted">Pagado · {coverage.coveragePercent}%</p>
            </div>
            <p className="flex items-start gap-1.5 text-xs text-faint">
              <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              El mes debe su tarifa mensual, repartida en cuatro cuotas: días 1–7, 8–14, 15–21 y 22–fin de mes.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-3">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">Hasta dónde está pagado</h3>
            <div>
              <p className="text-xs text-muted">Pagado hasta</p>
              <p className="text-md font-semibold" data-testid="paid-through">
                {through.paidThrough ? formatLongDate(through.paidThrough) : 'Ninguna cuota pagada todavía'}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted">Vencida más antigua</p>
              {through.nextPending ? (
                <p className="text-sm font-medium" data-testid="next-pending">
                  {formatWeekRange(through.nextPending)} ·{' '}
                  <Money value={Math.max(through.nextPending.amount_due_minor - through.nextPending.allocated_minor, 0)} />
                </p>
              ) : (
                <p className="text-sm font-medium text-positive" data-testid="next-pending">
                  Ninguna
                </p>
              )}
            </div>
            {through.currentWeek ? (
              <div>
                <p className="text-xs text-muted">Cuota actual</p>
                <p className="text-sm font-medium" data-testid="current-week">
                  {formatWeekRange(through.currentWeek)} ·{' '}
                  <Money value={Math.max(through.currentWeek.amount_due_minor - through.currentWeek.allocated_minor, 0)} /> · se paga el{' '}
                  {formatWeekdayDate(dueOn(through.currentWeek))}
                </p>
              </div>
            ) : null}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-border pt-3 text-sm">
              <dt className="text-muted">Vencido{through.weeksDue > 0 ? ` (${through.weeksDue} ${through.weeksDue === 1 ? 'cuota' : 'cuotas'})` : ''}</dt>
              <dd className={cn('text-right', through.outstandingMinor > 0 && 'text-warning')}>
                <Money value={through.outstandingMinor} />
              </dd>
              {data.summary && data.summary.overpaid_minor > 0 ? (
                <>
                  <dt className="text-muted">Pagado de más</dt>
                  <dd className="text-right text-info">
                    <Money value={data.summary.overpaid_minor} />
                  </dd>
                </>
              ) : null}
              {data.summary && data.summary.credit_minor > 0 ? (
                <>
                  <dt className="text-muted">Saldo a favor sin asignar</dt>
                  <dd className="text-right text-accent">
                    <Money value={data.summary.credit_minor} />
                  </dd>
                </>
              ) : null}
              <dt className="text-muted">Cuotas pagadas</dt>
              <dd className="text-right tabular">
                {through.weeksPaid} de {through.weeks}
              </dd>
            </dl>
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}

function PeriodPanel({
  period,
  payments,
  cancellations,
  today,
  routes,
  onClose,
}: {
  period: CoveragePeriod;
  payments: CoverageData['paymentsByPeriod'][string];
  cancellations: CoverageData['cancelled'];
  today: DateOnly;
  routes: CalendarRoutes;
  onClose: () => void;
}) {
  const outstanding = Math.max(period.amount_due_minor - period.allocated_minor, 0);
  const excess = Math.max(period.allocated_minor - period.amount_due_minor, 0);
  const isFuture = period.starts_on > today;

  return (
    <Card data-testid="period-panel">
      <CardContent className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted">Cuota</p>
            <p className="text-md font-semibold">{formatWeekRange(period)}</p>
          </div>
          <div className="flex items-center gap-2">
            <InstallmentStateBadge state={installmentState(period, today)} />
            <Button type="button" variant="ghost" size="icon" aria-label="Cerrar detalle" onClick={onClose}>
              <X aria-hidden />
            </Button>
          </div>
        </div>

        <dl className="grid grid-cols-3 gap-3 text-sm">
          <div>
            <dt className="text-muted">Del mes</dt>
            <dd className="font-semibold">
              <Money value={period.amount_due_minor} />
            </dd>
          </div>
          <div>
            <dt className="text-muted">Pagado</dt>
            <dd className="font-semibold text-positive">
              <Money value={period.allocated_minor} />
            </dd>
          </div>
          <div>
            <dt className="text-muted">{excess > 0 ? 'De más' : 'Pendiente'}</dt>
            <dd className={cn('font-semibold', excess > 0 ? 'text-info' : outstanding > 0 ? 'text-warning' : 'text-muted')}>
              <Money value={excess > 0 ? excess : outstanding} />
            </dd>
          </div>
        </dl>

        {!period.is_published ? (
          <p className="text-xs text-muted">Informe sin publicar{isFuture ? ' · la cuota aún no ha empezado' : ''}.</p>
        ) : null}

        {cancellations.length > 0 ? (
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Días cancelados</p>
            <ul className="space-y-1 pt-1">
              {cancellations.map((entry) => (
                <li key={entry.id}>
                  <Link
                    href={`${routes.dayCancellationBase}/${entry.id}` as AppRoute}
                    className="flex items-baseline justify-between gap-3 rounded-sm text-sm hover:underline"
                  >
                    <span className="min-w-0">
                      <CalendarX2 aria-hidden className="mr-1 inline size-3.5 text-muted" />
                      {entry.from === entry.to
                        ? `Día ${Number(entry.from.slice(8, 10))}`
                        : formatWeekRange({ starts_on: entry.from, ends_on: entry.to })}{' '}
                      · {entry.reason}
                      {entry.signed ? '' : ' · pendiente de firma'}
                    </span>
                    <span className="shrink-0 text-muted">
                      −<Money value={entry.amount_minor} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {payments.length > 0 ? (
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Pagos que la cubren</p>
            <ul className="mt-1 divide-y divide-border">
              {payments.map((line) => (
                <li key={line.payment_id} className="flex items-center justify-between py-1.5 text-sm">
                  <span className="inline-flex items-center gap-1.5">
                    <Receipt aria-hidden className="size-3.5 text-faint" />
                    {formatShortDate(line.paid_at.slice(0, 10))}
                    {line.method ? <span className="text-muted"> · {line.method}</span> : null}
                  </span>
                  <Money value={line.amount_minor} className="font-medium" />
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-xs text-muted">Ningún pago aplicado a esta cuota.</p>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          <Button asChild size="sm" variant="secondary">
            <Link href={`${routes.weekBase}/${period.id}` as AppRoute}>Ver cuota</Link>
          </Button>
          <Button asChild size="sm" variant="ghost">
            <Link href={routes.payments as AppRoute}>Ver pagos</Link>
          </Button>
          {routes.recordPaymentBase && outstanding > 0 ? (
            <Button asChild size="sm">
              <Link href={`${routes.recordPaymentBase}${period.id}` as AppRoute}>Registrar pago</Link>
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
