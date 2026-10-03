import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { ArrowLeft, Lock } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatDateTime, formatMonthTitle, formatWeekRange, monthKeyOf } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import { Badge, BreakdownBars, Button, Card, CardContent, Chip, ChipRow, List, Metric, Money, PageContainer, PageHeader, Row, Section, SkeletonList, StatusBadge } from '@/shared/ui';
import type { PeriodStatus } from '@/shared/ui';
import { getClosureView } from '@/modules/closures/queries';
import { CloseMonthButton, ReopenMonthButton } from '@/modules/closures/components/closure-actions';
import { CloseChecklistView } from '@/modules/closures/components/close-checklist';

export const metadata: Metadata = { title: 'Cierre mensual' };
export const dynamic = 'force-dynamic';

const DRIFT_LABELS: Partial<Record<string, string>> = {
  generated_minor: 'Generado',
  collected_minor: 'Pagado',
  outstanding_minor: 'Pendiente',
  overpaid_minor: 'Pagado de más',
  cash_received_minor: 'Recibido en el mes',
  income_minor: 'Cobros',
  expenses_minor: 'Gastos',
  net_minor: 'Neto',
};

function toBreakdown(record: Record<string, number>) {
  return Object.entries(record)
    .map(([label, amount]) => ({ id: label, label, amount: Number(amount) }))
    .sort((a, b) => b.amount - a.amount);
}

async function Content({ monthKey }: { monthKey?: string }) {
  const session = await requireOwnerPage();
  const view = await getClosureView(session, monthKey);
  const label = formatMonthTitle(view.month);
  const summary = view.summary;
  const isClosed = view.closure?.status === 'CLOSED';
  const fromSnapshot = view.summarySource === 'snapshot';

  return (
    <>
      <ChipRow className="mb-4">
        {view.availableMonths.map((month) => (
          <Chip key={month} href={`/informes/cierre?mes=${month}` as '/informes/cierre'} selected={view.month === month}>
            {formatMonthTitle(month)}
          </Chip>
        ))}
      </ChipRow>

      <Card>
        <CardContent className="space-y-4">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-lg font-semibold tracking-tight">{label}</h2>
            {view.closure ? (
              <Badge tone={isClosed ? 'positive' : 'warning'}>{isClosed ? 'Cerrado' : 'Reabierto'}</Badge>
            ) : (
              <Badge>Abierto</Badge>
            )}
          </div>

          {fromSnapshot && view.closure ? (
            <p className="text-xs text-muted">
              <Lock aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />
              Estado al cierre — la foto guardada el {formatDateTime(view.closure.closed_at, session.timezone)}.
            </p>
          ) : null}

          <div>
            <p className="pb-2 text-xs font-semibold uppercase tracking-wide text-muted">Profesional</p>
            <div className="grid grid-cols-3 gap-3">
              <Metric label="Generado" value={summary.generated_minor} />
              <Metric label="Pagado" value={summary.collected_minor} tone="positive" />
              <Metric
                label="Pendiente"
                value={summary.outstanding_minor}
                tone={summary.outstanding_minor > 0 ? 'warning' : 'muted'}
              />
            </div>
            {(summary.overpaid_minor ?? 0) > 0 ? (
              <p className="pt-2 text-xs text-info">
                Pagado de más en alguna cuota: {formatMoney(summary.overpaid_minor)}. Ese exceso no cubre otras
                cuotas; el pendiente de arriba es el de cada cuota sumado.
              </p>
            ) : null}
            <p className="pt-2 text-xs text-muted">
              Dinero recibido en el mes: {formatMoney(summary.cash_received_minor)}
              {summary.refunds_minor > 0 ? ` (${formatMoney(summary.gross_received_minor)} menos ${formatMoney(summary.refunds_minor)} devueltos)` : ''}
              {' '}— incluye pagos de cuotas de otros meses.
            </p>
          </div>

          <div className="border-t border-border pt-3">
            <p className="pb-2 text-xs font-semibold uppercase tracking-wide text-muted">Personal</p>
            <div className="grid grid-cols-3 gap-3">
              <Metric label="Cobros" value={summary.income_minor - summary.refund_transactions_minor} tone="positive" />
              <Metric label="Gastos" value={summary.expenses_minor} />
              <Metric
                label="Neto"
                value={summary.net_minor}
                tone={summary.net_minor >= 0 ? 'positive' : 'warning'}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {view.drift ? (
        <Card className="mt-4 border-warning/40">
          <CardContent className="space-y-2">
            <p className="text-sm font-semibold">Estado actual</p>
            <p className="text-xs text-muted">
              Desde el cierre ha cambiado dinero con fecha de este mes (un pago tardío de sus cuotas, por ejemplo).
              Arriba está la foto del cierre; esto es lo que dicen las cuentas hoy.
            </p>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
              {view.drift.map((item) => (
                <div key={item.key} className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted">{DRIFT_LABELS[item.key] ?? item.key}</dt>
                  <dd className="font-semibold tabular-nums">
                    <Money value={item.live} />
                  </dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      ) : null}

      {(summary.periods ?? []).length > 0 ? (
        <Section title={fromSnapshot ? 'Cuotas del mes (al cierre)' : 'Cuotas del mes'}>
          <List>
            {summary.periods.map((period) => (
              <Row
                key={period.id}
                href={`/semanas/${period.id}`}
                title={formatWeekRange(period)}
                subtitle={<StatusBadge status={period.status as PeriodStatus} />}
                trailing={
                  <div>
                    <Money value={period.due_minor} className="block text-sm font-semibold" />
                    <span className="text-xs text-muted">
                      cobrado <Money value={period.allocated_minor} />
                    </span>
                  </div>
                }
              />
            ))}
          </List>
        </Section>
      ) : null}

      <div className="pt-6">
        <Card>
          <CardContent className="space-y-2">
            <p className="text-sm font-semibold">{fromSnapshot ? 'Gastos por categoría (al cierre)' : 'Gastos por categoría'}</p>
            <BreakdownBars
              items={toBreakdown(summary.expenses_by_category ?? {})}
              caption="Gastos por categoría en el mes"
              emptyMessage="Sin gastos este mes."
            />
          </CardContent>
        </Card>
      </div>

      <Section title={isClosed ? 'Cierre' : 'Cerrar el mes'}>
        {isClosed && view.closure ? (
          <Card>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted">
                Cerrado el {formatDateTime(view.closure.closed_at, session.timezone)}
                {view.closure.closed_by_name ? ` por ${view.closure.closed_by_name}` : ''}. Mientras esté cerrado
                no se puede registrar, reembolsar ni anular nada con fecha de {label}: para tocar algo de este
                mes, reábrelo primero. Los pagos tardíos de sus cuotas sí se admiten: la foto guardada al cerrar
                no cambia, y si las cuentas de hoy difieren se muestran aparte como «Estado actual».
              </p>
              <ReopenMonthButton month={view.month} label={label} />
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            <CloseChecklistView checklist={view.checklist} month={view.month} />
            {view.checklist.can_close ? (
              <CloseMonthButton month={view.month} label={label} idempotencyKey={randomUUID()} hasWarnings={view.checklist.items.length > 0} />
            ) : null}
          </div>
        )}

        {view.events.length > 0 ? (
          <ol className="space-y-1.5 pt-3">
            {view.events.map((event) => (
              <li key={event.id} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="text-muted">
                  {event.event === 'CLOSED' ? 'Cerrado' : 'Reabierto'}
                  {event.actor_name ? ` por ${event.actor_name}` : ''}
                  {event.reason ? ` — ${event.reason}` : ''}
                </span>
                <time dateTime={event.created_at} className="shrink-0 text-faint">
                  {formatDateTime(event.created_at, session.timezone)}
                </time>
              </li>
            ))}
          </ol>
        ) : null}
      </Section>

      {view.closures.length > 0 ? (
        <Section title="Meses cerrados">
          <List>
            {view.closures.map((closure) => (
              <Row
                key={closure.id}
                href={`/informes/cierre?mes=${monthKeyOf(closure.month)}`}
                leading={<Lock aria-hidden />}
                title={formatMonthTitle(monthKeyOf(closure.month))}
                subtitle={closure.status === 'CLOSED' ? 'Cerrado' : 'Reabierto'}
                trailing={<Money value={closure.net_minor} className="text-sm font-semibold" colored />}
              />
            ))}
          </List>
        </Section>
      ) : null}
    </>
  );
}

export default async function MonthlyClosurePage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const { mes } = await searchParams;

  return (
    <PageContainer width="wide">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/informes">
            <ArrowLeft aria-hidden />
            Informes
          </Link>
        </Button>
      </div>

      <PageHeader title="Cierre mensual" description="Revisa el mes y guárdalo cuando esté cuadrado." />

      <Suspense fallback={<SkeletonList rows={4} />}>
        <Content {...(mes ? { monthKey: mes } : {})} />
      </Suspense>
    </PageContainer>
  );
}
