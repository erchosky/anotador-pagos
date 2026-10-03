import Link from 'next/link';
import { ArrowRight, CalendarDays, CalendarRange, CalendarX2, Check, Download, PenLine, Receipt, TriangleAlert } from 'lucide-react';
import { formatLongDate, formatMonthTitle, formatMonthUpper, formatPaymentDate, formatWeekRange, formatWeekdayDate, monthKeyOf } from '@/shared/dates';
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  List,
  Money,
  PaymentKindIcon,
  ProgressBar,
  Row,
  Section,
  StatusBadge,
  cn,
} from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import { dueOn, installmentState, missingOf } from '@/modules/coverage/coverage';
import { InstallmentTimeline } from '@/modules/coverage/components/installment-timeline';
import type { ClientDashboard } from '../queries';
import { clientStatus, type ClientStatusTone } from '../status';

const STATUS_STYLE: Record<ClientStatusTone, { box: string; icon: typeof Check }> = {
  warning: { box: 'bg-warning-soft text-warning', icon: TriangleAlert },
  accent: { box: 'bg-accent-soft text-accent', icon: PenLine },
  positive: { box: 'bg-positive-soft text-positive', icon: Check },
};

/**
 * The CLIENT home screen.
 *
 * Rendered both at `/cliente` and inside the OWNER's "Ver como cliente"
 * preview. Sharing the component, on top of the role-independent `client_*`
 * views, is what makes the preview honest rather than a mock-up (ADR-008).
 *
 * It answers three questions in this order: is something waiting for me, what
 * does this month owe and how much of it is paid, and which installment am I
 * in. Nothing here speaks accounting: no allocation, no ledger, no unassigned
 * balance — only months, installments and money (§30).
 */
export function ClientDashboardView({
  data,
  displayName,
  timezone,
  weekBasePath,
  readOnly = false,
  pendingDayCancellations = [],
}: {
  data: ClientDashboard;
  displayName: string;
  timezone: string;
  weekBasePath: '/cliente/semanas' | '/vista-cliente/semanas';
  readOnly?: boolean;
  /** Tickets of days not charged waiting for this CLIENT's signature (0059). */
  pendingDayCancellations?: Array<{ id: string; starts_on: string; ends_on: string; amount_minor: number; reason: string }>;
}) {
  // The current month while it has installments; otherwise the latest month
  // that does, so the report of the last active month is always one tap away.
  const month = data.currentMonth ?? data.months[0] ?? null;
  const monthKey = month ? monthKeyOf(month.month_key) : data.month;
  const isCurrent = month !== null && monthKey === data.month;
  const coverage = data.coverage;
  // Owed = ended and unpaid (0044). The installment in progress is a due date, not a debt.
  const overdueCount = coverage?.weeks_due ?? 0;

  const installments = data.installments;
  const current = installments.find((i) => i.starts_on <= data.today && data.today <= i.ends_on) ?? null;
  const signature = readOnly ? null : data.pendingSignatures[0] ?? null;
  const status = clientStatus({
    coverage,
    pendingSignatures: readOnly ? [] : data.pendingSignatures,
    pendingDayCancellations: readOnly ? [] : pendingDayCancellations,
  });
  const StatusIcon = status ? STATUS_STYLE[status.tone].icon : Check;

  return (
    <>
      <header className="space-y-3 pb-4">
        <h1 className="text-xl font-semibold tracking-tight">Hola, {displayName}</h1>
        {/* How things stand, in one line, and the one thing to do about it. */}
        {status ? (
          <div
            className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md px-3 py-2.5 text-sm', STATUS_STYLE[status.tone].box)}
            role="status"
            data-testid="client-status"
            data-tone={status.tone}
          >
            <p className="flex min-w-0 flex-1 items-start gap-2 font-medium" data-testid={status.tone === 'positive' ? 'client-up-to-date' : undefined}>
              <StatusIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>{status.text}</span>
            </p>
            {status.action && !readOnly ? (
              <Link
                href={status.action.href as AppRoute}
                className="inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline"
              >
                {status.action.label}
                <ArrowRight aria-hidden className="size-3.5" />
              </Link>
            ) : null}
          </div>
        ) : null}
      </header>

      {/* Waiting for you: the only thing that can outrank the month. */}
      {signature ? (
        <Card className="mb-4 border-accent bg-accent-soft/40" data-testid="client-pending-signature">
          <CardContent className="space-y-3">
            <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-accent">
              <PenLine aria-hidden className="size-3.5" />
              Pago pendiente de confirmación
            </p>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <Money value={signature.amount_minor} className="text-2xl font-semibold tracking-tight" />
              <span className="text-sm text-muted">
                anotado el {formatPaymentDate(signature, timezone, 'long')}
                {signature.method ? ` · ${signature.method}` : ''}
              </span>
            </div>
            <Button asChild className="w-full sm:w-auto">
              <Link href={`/cliente/pagos/${signature.payment_id}/confirmar` as AppRoute}>Confirmar</Link>
            </Button>
            {data.pendingSignatures.length > 1 ? (
              <p className="text-sm text-muted">
                Tienes {data.pendingSignatures.length} pagos por confirmar.{' '}
                <Link href="/cliente/pagos?filtro=por-confirmar" className="font-medium text-accent hover:underline">
                  Verlos todos
                </Link>
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {!readOnly
        ? pendingDayCancellations.map((ticket) => (
            <Card key={ticket.id} className="mb-4 border-accent bg-accent-soft/40" data-testid="client-pending-day-cancellation">
              <CardContent className="space-y-3">
                <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-accent">
                  <CalendarX2 aria-hidden className="size-3.5" />
                  Días cancelados por firmar
                </p>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <Money value={ticket.amount_minor} className="text-2xl font-semibold tracking-tight" />
                  <span className="text-sm text-muted">
                    sin cobrar · días {formatWeekRange(ticket)} · {ticket.reason}
                  </span>
                </div>
                <Button asChild className="w-full sm:w-auto">
                  <Link href={`/cliente/dias-cancelados/${ticket.id}` as AppRoute}>Revisar y firmar</Link>
                </Button>
              </CardContent>
            </Card>
          ))
        : null}

      {/* The month: what it owes, what is paid, what is left. */}
      <Card data-testid="client-headline">
        <CardContent className="space-y-4">
          {!month ? (
            <div className="space-y-1">
              <p className="text-xl font-semibold tracking-tight">Todavía no hay nada que pagar</p>
              <p className="text-sm text-muted">Cuando empiece el primer mes aparecerá aquí.</p>
            </div>
          ) : (
            <>
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                  {isCurrent ? formatMonthUpper(monthKey) : formatMonthTitle(monthKey)}
                </p>
                <p className="text-sm text-muted">
                  Acuerdo mensual <Money value={month.generated_minor} className="font-medium text-text" />
                </p>
              </div>

              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
                <div>
                  <p className="text-xs text-muted">Pagado</p>
                  <Money value={month.paid_minor} className="block text-2xl font-semibold tracking-tight text-positive" />
                </div>
                <div>
                  <p className="text-xs text-muted">Pendiente</p>
                  <Money
                    value={month.outstanding_minor}
                    className={cn(
                      'block text-2xl font-semibold tracking-tight',
                      month.outstanding_minor > 0 ? 'text-text' : 'text-muted',
                    )}
                  />
                </div>
              </div>

              <ProgressBar value={month.paid_minor} total={month.generated_minor} label="Pagado este mes" />

              {/* «Al día» or what is overdue is said once, in the status line above. */}
              {!readOnly && (overdueCount > 0 || (current && current.status !== 'PAID')) ? (
                <Button asChild variant="secondary" size="sm" className="w-full sm:w-auto">
                  <Link href="/cliente/pagos/avisar">
                    <Receipt aria-hidden />
                    Ya he pagado
                  </Link>
                </Button>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      {/* The installment in progress, then the month's four. */}
      {current ? (
        <Card className="mt-4">
          <CardContent className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Cuota actual</p>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="text-md font-semibold">{formatWeekRange(current)}</p>
              <Money
                value={missingOf(current) > 0 ? missingOf(current) : current.amount_due_minor}
                className="text-xl font-semibold tracking-tight"
              />
            </div>
            <p className="text-sm text-muted" data-testid="client-current-week">
              {installmentState(current, data.today) === 'paid' || installmentState(current, data.today) === 'overpaid'
                ? 'Ya está pagada.'
                : `${missingOf(current) < current.amount_due_minor ? 'Queda pendiente. ' : 'Pendiente. '}Se paga el ${formatWeekdayDate(dueOn(current))}.`}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {installments.length > 0 ? (
        <div className="mt-4 space-y-2">
          <InstallmentTimeline installments={installments} today={data.today} />
          <p className="text-xs text-faint">El mes se paga en cuatro cuotas: días 1–7, 8–14, 15–21 y 22–fin de mes.</p>
        </div>
      ) : null}

      {coverage && coverage.weeks > 0 ? (
        <Card className="mt-4">
          <CardContent className="space-y-3">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-muted">Pagado hasta</dt>
                <dd className="font-medium" data-testid="client-paid-through">
                  {coverage.paid_through ? formatLongDate(coverage.paid_through) : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Cuota vencida más antigua</dt>
                <dd className="font-medium" data-testid="client-next-pending">
                  {coverage.next_pending ? formatWeekRange(coverage.next_pending) : 'Ninguna'}
                </dd>
              </div>
            </dl>
            {coverage.credit_minor > 0 ? (
              <p className="text-sm text-muted">
                Tienes <Money value={coverage.credit_minor} className="font-medium text-text" /> a tu favor para las
                próximas cuotas.
              </p>
            ) : null}
            {readOnly ? null : (
              <Link href="/cliente/calendario" className="inline-flex items-center gap-1.5 text-sm font-medium text-accent">
                <CalendarRange aria-hidden className="size-4" />
                Ver el calendario
                <ArrowRight aria-hidden className="size-3.5" />
              </Link>
            )}
          </CardContent>
        </Card>
      ) : null}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Section title="Última cuota publicada">
          {data.latestWeek ? (
            <Card>
              <CardContent className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-md font-semibold">{formatWeekRange(data.latestWeek)}</p>
                    {data.latestWeek.title ? (
                      <p className="truncate text-sm text-muted">{data.latestWeek.title}</p>
                    ) : null}
                  </div>
                  <StatusBadge status={data.latestWeek.status} />
                </div>
                <Button asChild size="sm" variant="secondary">
                  <Link href={`${weekBasePath}/${data.latestWeek.id}` as AppRoute}>
                    Ver el trabajo
                    <ArrowRight aria-hidden />
                  </Link>
                </Button>
              </CardContent>
            </Card>
          ) : (
            <List>
              <EmptyState
                icon={<CalendarDays />}
                title="Todavía no hay ninguna cuota publicada."
                description="Cuando se publique la primera, aparecerá aquí y te avisaremos."
              />
            </List>
          )}
        </Section>

        <Section
          title="Últimos pagos"
          action={
            readOnly ? null : (
              <Link href="/cliente/pagos" className="text-sm font-medium text-accent hover:underline">
                Ver todos
              </Link>
            )
          }
        >
          {data.recentPayments.length > 0 ? (
            <List>
              {data.recentPayments.map((payment) => (
                <Row
                  key={payment.id}
                  href={readOnly || payment.kind === 'REFUND' ? undefined : (`/cliente/pagos/${payment.id}` as AppRoute)}
                  leading={<PaymentKindIcon kind={payment.kind} />}
                  title={
                    <span className="flex items-center gap-2">
                      <Money value={payment.amount_minor} />
                      {payment.kind === 'REFUND' ? <Badge tone="danger">Devolución</Badge> : null}
                    </span>
                  }
                  subtitle={`${formatPaymentDate(payment, timezone, 'compact')}${
                    payment.payment_method ? ` · ${payment.payment_method}` : ''
                  }${payment.month_total ? ' · total del mes' : ''}`}
                  trailing={
                    readOnly || payment.kind === 'REFUND' ? undefined : <ArrowRight aria-hidden className="size-4 text-faint" />
                  }
                />
              ))}
            </List>
          ) : (
            <List>
              <EmptyState icon={<Receipt />} title="Todavía no tienes pagos registrados este mes." />
            </List>
          )}
        </Section>
      </div>

      {month && !readOnly ? (
        <Section title={`Informe de ${formatMonthTitle(monthKey)}`}>
          <Card>
            <CardContent>
              <a
                href={`/api/exportar/informe-mensual?mes=${monthKey}`}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-accent"
              >
                <Download aria-hidden className="size-4" />
                Descargar el informe del mes
              </a>
            </CardContent>
          </Card>
        </Section>
      ) : null}

      {data.months.length > (isCurrent ? 1 : 0) ? (
        <Section title="Historial por mes">
          <List>
            {data.months.slice(0, 12).map((row) => (
              <Row
                key={row.month_key}
                title={formatMonthTitle(monthKeyOf(row.month_key))}
                subtitle={`${row.week_count} ${row.week_count === 1 ? 'cuota' : 'cuotas'}`}
                trailing={
                  <div className="text-right">
                    <Money value={row.paid_minor} className="block text-sm font-semibold" />
                    {row.outstanding_minor > 0 ? (
                      <span className="text-xs text-warning">
                        pendiente <Money value={row.outstanding_minor} />
                      </span>
                    ) : (
                      <span className="text-xs text-positive">pagado</span>
                    )}
                  </div>
                }
              />
            ))}
          </List>
        </Section>
      ) : null}
    </>
  );
}
