import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { ArrowRight, CalendarX2, Check, Megaphone, PenLine, Plus, Receipt, ShieldCheck, TriangleAlert } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatMoney } from '@/shared/money';
import {
  addDays,
  formatCompactDate,
  formatLongDate,
  formatMonthUpper,
  formatPaymentDate,
  formatShortDate,
  formatWeekRange,
  formatWeekdayDate,
} from '@/shared/dates';
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  List,
  Metric,
  Money,
  PageContainer,
  PageHeader,
  PaymentKindIcon,
  ProgressBar,
  Row,
  Section,
  SkeletonDashboard,
  cn,
} from '@/shared/ui';
import { getOwnerDashboard } from '@/modules/dashboard/queries';
import { QuickActions } from '@/modules/dashboard/components/quick-actions';
import { InstallmentTimeline } from '@/modules/coverage/components/installment-timeline';
import { listPaymentNotices } from '@/modules/payment-notices/queries';
import { listDayCancellations } from '@/modules/day-cancellations/queries';

export const metadata: Metadata = { title: 'Inicio' };
export const dynamic = 'force-dynamic';

/**
 * The home screen, in the order the OWNER acts on it (§30).
 *
 * NECESITA TU ATENCIÓN comes first and only exists when there is something to
 * do: a «ya te he pagado» to record, days waiting for a signature, a payment
 * nobody has confirmed, installments overdue. ESTE MES is the obligation: the
 * agreement, what is paid, what is left and the month's four installments.
 * RECIBIDO is the money that actually arrived, and the last payments. No
 * figure appears twice; the OWNER's own money lives in Finanzas.
 */
async function DashboardContent() {
  const session = await requireOwnerPage();
  const [data, notices, cancellations] = await Promise.all([
    getOwnerDashboard(session),
    listPaymentNotices(session, { open: true }),
    listDayCancellations(session),
  ]);
  const week = data.currentPeriod;
  const unsignedCancellations = cancellations.filter((ticket) => ticket.status === 'PENDING');
  const who = data.clientName ?? 'El cliente';
  const lastPayment = data.recentPayments.find((payment) => payment.status === 'RECORDED') ?? null;

  const attention: Array<{ href: string; title: string; detail: string; icon: typeof Receipt }> = [];
  for (const notice of notices) {
    attention.push({
      href: `/pagos/nuevo?aviso=${notice.id}`,
      title: `${who} dice que ha pagado ${formatMoney(notice.amount_minor)}`,
      detail: `${formatCompactDate(notice.paid_on)}${notice.method ? ` · ${notice.method}` : ''}${notice.has_proof ? ' · con captura' : ''}. Regístralo o descártalo.`,
      icon: Megaphone,
    });
  }
  if (unsignedCancellations.length > 0) {
    attention.push({
      href: unsignedCancellations.length === 1 ? `/dias-cancelados/${unsignedCancellations[0]!.id}` : '/dias-cancelados',
      title:
        unsignedCancellations.length === 1
          ? 'Días cancelados esperando la firma'
          : `${unsignedCancellations.length} tickets de días cancelados sin firmar`,
      detail: `${who} tiene que firmarlos para que se descuenten.`,
      icon: CalendarX2,
    });
  }
  if (lastPayment && lastPayment.kind === 'PAYMENT' && lastPayment.confirmation_status !== 'CONFIRMED' && lastPayment.confirmation_status !== 'PENDING') {
    attention.push({
      href: `/pagos/${lastPayment.id}#confirmacion`,
      title: `El último pago (${formatMoney(lastPayment.amount_minor)}) está sin confirmar`,
      detail: `Pide a ${who} que lo firme para tenerlo por escrito.`,
      icon: ShieldCheck,
    });
  }
  if (data.pendingPeriodCount > 0) {
    const oldest = data.pendingPeriods[0];
    attention.push({
      href: '/semanas?solo=pendientes',
      title:
        data.pendingPeriodCount === 1
          ? '1 cuota vencida sin cobrar'
          : `${data.pendingPeriodCount} cuotas vencidas sin cobrar`,
      detail: oldest
        ? `La más antigua, ${formatWeekRange(oldest)}, se debía el ${formatShortDate(addDays(oldest.ends_on, 1))}.`
        : 'Cuotas que ya terminaron y siguen sin pagarse.',
      icon: TriangleAlert,
    });
  }
  if (data.unallocatedPayments > 0) {
    attention.push({
      href: '/pagos?filtro=sin-asignar',
      title: `${data.unallocatedPayments} pago${data.unallocatedPayments > 1 ? 's' : ''} con dinero sin asignar`,
      detail: 'Hay dinero cobrado que todavía no cubre ninguna cuota.',
      icon: Receipt,
    });
  }
  if (data.pendingConfirmations > 0) {
    attention.push({
      href: '/pagos',
      title: `${data.pendingConfirmations} confirmación${data.pendingConfirmations > 1 ? 'es' : ''} sin respuesta`,
      detail: `${who} todavía no ha firmado.`,
      icon: ShieldCheck,
    });
  }
  if (week && !week.is_published && week.report_id) {
    attention.push({
      href: `/semanas/${week.id}/editar`,
      title: 'La cuota actual tiene un informe sin publicar',
      detail: `${who} no lo ve hasta que lo publiques.`,
      icon: PenLine,
    });
  }
  if (week && week.is_published && week.has_unpublished_changes) {
    attention.push({
      href: `/semanas/${week.id}/editar`,
      title: 'Tienes cambios sin publicar en la cuota actual',
      detail: `${who} sigue viendo la versión anterior.`,
      icon: PenLine,
    });
  }

  return (
    <>
      <PageHeader title={`Hola, ${session.displayName}`} actions={<QuickActions />} />

  {/* NECESITA TU ATENCIÓN first: only when there is something to do. */}
      {attention.length > 0 ? (
        <Section title="Necesita tu atención" className="pb-4">
          <List>
            {attention.map((item) => {
              const Icon = item.icon;
              return (
                <Row
                  key={item.title}
                  href={item.href as '/pagos'}
                  leading={<Icon aria-hidden className={cn(item.icon === TriangleAlert && 'text-warning')} />}
                  title={item.title}
                  subtitle={item.detail}
                  trailing={<ArrowRight aria-hidden className="size-4 text-faint" />}
                />
              );
            })}
          </List>
        </Section>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        {/* ESTE MES: the obligation and how much of it is paid. */}
        <Section title={formatMonthUpper(data.month)} className="min-w-0 pt-0">
          <Card>
            <CardContent className="space-y-4">
              <p className="text-xs text-muted">
                Acuerdo mensual
                {data.monthRateMinor !== null ? (
                  <>
                    {' '}
                    <Money value={data.monthRateMinor} className="font-medium text-text" />
                  </>
                ) : null}{' '}
                · cuatro cuotas
              </p>

              <div className="grid grid-cols-3 gap-3" data-testid="month-obligation">
                <Metric label="Del mes" value={data.monthGeneratedMinor} />
                <Metric label="Pagado" value={data.monthCollectedMinor} tone="positive" />
                <Metric
                  label="Pendiente"
                  value={data.monthOutstandingMinor}
                  tone={data.monthOutstandingMinor > 0 ? 'warning' : 'muted'}
                />
              </div>
              <ProgressBar value={data.monthCollectedMinor} total={data.monthGeneratedMinor} label="Pagado este mes" />

              {data.monthPeriods.length > 0 ? (
                <InstallmentTimeline installments={data.monthPeriods} today={data.today} hrefBase="/semanas" />
              ) : null}

              {week ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                  <div className="min-w-0">
                    <p className="text-xs uppercase tracking-wide text-muted">Cuota actual</p>
                    <p className="text-sm font-medium">{formatWeekRange(week)}</p>
                    {week.outstanding_minor > 0 ? (
                      <p className="text-xs text-muted" data-testid="current-week-due">
                        Se paga el {formatWeekdayDate(addDays(week.ends_on, 1))}.
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {week.is_published ? <Badge tone="positive">Publicada</Badge> : <Badge>Sin publicar</Badge>}
                    <Button asChild size="sm" variant={week.report_id ? 'secondary' : 'primary'}>
                      <Link href={`/semanas/${week.id}/editar`}>
                        <PenLine aria-hidden />
                        {week.report_id ? 'Editar informe' : 'Escribir informe'}
                      </Link>
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2 border-t border-border pt-3">
                  <p className="text-sm text-muted">
                    No hay ninguna cuota activa. Puede que el acuerdo esté pausado o que aún no haya empezado.
                  </p>
                  <Button asChild variant="secondary" size="sm">
                    <Link href="/ajustes/acuerdo">Revisar el acuerdo</Link>
                  </Button>
                </div>
              )}

              {data.monthOverpaidMinor > 0 ? (
                <p className="text-xs text-info" data-testid="month-overpaid">
                  Pagado de más en alguna cuota: <Money value={data.monthOverpaidMinor} className="text-info" />. Ese
                  exceso no cubre otras cuotas; el pendiente es el de cada cuota sumado.
                </p>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-sm">
                {data.coverage && data.coverage.weeks_due === 0 ? (
                  <span className="inline-flex items-center gap-1.5 text-positive" data-testid="coverage-headline">
                    <Check aria-hidden className="size-4" />
                    {who} está al día
                    {data.coverage.paid_through ? `, cubierto hasta el ${formatLongDate(data.coverage.paid_through)}` : ''}
                  </span>
                ) : data.coverage ? (
                  <span className="inline-flex items-center gap-1.5 text-warning" data-testid="coverage-headline">
                    <TriangleAlert aria-hidden className="size-4" />
                    Vencido sin cobrar <Money value={data.coverage.outstanding_minor} className="font-semibold" />
                  </span>
                ) : (
                  <span className="text-muted">Todavía no hay cuotas que cubrir.</span>
                )}
                <Link href="/calendario" className="inline-flex items-center gap-1 font-medium text-accent">
                  Ver calendario
                  <ArrowRight aria-hidden className="size-3.5" />
                </Link>
              </div>
            </CardContent>
          </Card>
        </Section>

        {/* RECIBIDO: the money that arrived, then the last payments. */}
        <div className="min-w-0 space-y-4">
          <Section title={`Recibido en ${formatMonthUpper(data.month).toLowerCase()}`} className="pt-0">
            <Card>
              <CardContent className="space-y-2" data-testid="month-received">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <Money value={data.monthCashReceivedMinor} className="text-2xl font-semibold tracking-tight" />
                  {data.monthExtrasMinor > 0 ? (
                    <Link href="/finanzas/extras" className="text-sm text-accent" data-testid="month-extras">
                      + <Money value={data.monthExtrasMinor} className="text-accent" /> de extras
                    </Link>
                  ) : null}
                </div>
                {data.monthReceivedByMethod.length > 0 ? (
                  <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted">
                    {data.monthReceivedByMethod.map((entry) => (
                      <span key={entry.method}>
                        {entry.method} <Money value={entry.amount_minor} className="text-text" />
                      </span>
                    ))}
                  </p>
                ) : null}
                <p className="text-xs text-faint">
                  Dinero que ha llegado este mes{data.monthRefundsMinor > 0 ? ', ya descontados los reembolsos' : ''}. Puede
                  cubrir cuotas de otros meses.
                </p>
              </CardContent>
            </Card>
          </Section>

          <Section title="Últimos pagos" action={<Link href="/pagos" className="text-sm text-accent">Ver todos</Link>}>
            {data.recentPayments.length === 0 ? (
              <List>
                <EmptyState
                  icon={<Receipt />}
                  title={`Todavía no hay pagos en ${formatMonthUpper(data.month).toLowerCase()}.`}
                  description={`Cuando ${who} te pague, anótalo y se repartirá entre las cuotas pendientes.`}
                  action={
                    <Button asChild size="sm">
                      <Link href="/pagos/nuevo">
                        <Plus aria-hidden />
                        Registrar primer pago
                      </Link>
                    </Button>
                  }
                />
              </List>
            ) : (
              <List>
                {data.recentPayments.map((payment) => (
                  <Row
                    key={payment.id}
                    href={`/pagos/${payment.id}`}
                    leading={<PaymentKindIcon kind={payment.kind} extra={payment.extra_minor > 0} />}
                    title={
                      <span className="flex items-center gap-2">
                        <Money
                          value={
                            payment.kind === 'REFUND'
                              ? -(payment.amount_minor + payment.extra_minor)
                              : payment.amount_minor + payment.extra_minor
                          }
                          colored={payment.status === 'RECORDED'}
                          className={payment.status === 'VOIDED' ? 'text-muted line-through' : undefined}
                        />
                        {payment.status === 'VOIDED' ? <Badge>Anulado</Badge> : null}
                        {payment.unallocated_minor > 0 ? <Badge tone="warning">Sin asignar</Badge> : null}
                      </span>
                    }
                    subtitle={`${formatPaymentDate(payment, session.timezone, 'compact')}${payment.method ? ` · ${payment.method}` : ''}${
                      payment.month_total ? ' · total del mes' : ''
                    }${payment.week_count > 0 ? ` · ${payment.week_count} cuota${payment.week_count > 1 ? 's' : ''}` : ''}${
                      payment.extra_minor > 0 ? ` · extra ${formatMoney(payment.extra_minor)}` : ''
                    }`}
                  />
                ))}
              </List>
            )}
          </Section>

        </div>
      </div>
    </>
  );
}

export default function OwnerDashboardPage() {
  return (
    <PageContainer width="full">
      <Suspense fallback={<SkeletonDashboard />}>
        <DashboardContent />
      </Suspense>
    </PageContainer>
  );
}
