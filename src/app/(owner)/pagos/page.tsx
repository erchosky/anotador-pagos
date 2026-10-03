import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Receipt, RotateCcw, X } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatMoney } from '@/shared/money';
import { DAY_UNKNOWN_NOTE, formatPaymentDate } from '@/shared/dates';
import { Badge, Button, Chip, ChipRow, EmptyState, List, Money, PageContainer, PageHeader, Pager, Row, cn } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import { withParams } from '@/shared/ui/query-params';
import { listPayments, type PaymentFilter, type PaymentListItem } from '@/modules/payments/queries';

export const metadata: Metadata = { title: 'Pagos' };
export const dynamic = 'force-dynamic';

const FILTERS: Array<{ value: PaymentFilter; label: string }> = [
  { value: 'todos', label: 'Todos' },
  { value: 'pagos', label: 'Pagos' },
  { value: 'sin-asignar', label: 'Con saldo sin asignar' },
  { value: 'reembolsos', label: 'Reembolsos' },
  { value: 'anulados', label: 'Anulados' },
];

function isFilter(value: string | undefined): value is PaymentFilter {
  return FILTERS.some((filter) => filter.value === value);
}

const CONFIRMATION: Record<string, { label: string; tone: 'positive' | 'warning' | 'neutral' }> = {
  CONFIRMED: { label: 'Confirmado', tone: 'positive' },
  PENDING: { label: 'Por confirmar', tone: 'warning' },
  EXPIRED: { label: 'Solicitud caducada', tone: 'neutral' },
  REVOKED: { label: 'Solicitud retirada', tone: 'neutral' },
};

function PaymentBadges({ payment }: { payment: PaymentListItem }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {payment.kind === 'REFUND' ? <Badge tone="danger">Reembolso</Badge> : null}
      {payment.historical ? <Badge>{payment.month_total ? 'Histórico · total del mes' : 'Histórico'}</Badge> : null}
      {payment.status === 'VOIDED' ? <Badge>Anulado</Badge> : null}
      {payment.unallocated_minor > 0 && payment.status === 'RECORDED' ? <Badge tone="warning">Sin asignar</Badge> : null}
      {payment.refunded_minor > 0 && payment.status === 'RECORDED' ? <Badge tone="warning">Reembolsado en parte</Badge> : null}
      {payment.kind === 'PAYMENT' && payment.confirmation_status && CONFIRMATION[payment.confirmation_status] ? (
        <Badge tone={CONFIRMATION[payment.confirmation_status]!.tone}>{CONFIRMATION[payment.confirmation_status]!.label}</Badge>
      ) : null}
    </span>
  );
}

type Params = { filtro?: string; cursor?: string; mes?: string };

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requireOwnerPage();
  const params = await searchParams;
  const filter: PaymentFilter = isFilter(params.filtro) ? params.filtro : 'todos';
  const page = await listPayments(session, { filter, cursor: params.cursor, month: params.mes });
  const href = (patch: Record<string, string | null | undefined>) =>
    withParams('/pagos', params, patch, { drop: ['cursor'] }) as AppRoute;

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Pagos"
        description="Todo lo que has cobrado del acuerdo, y qué cubre cada pago."
        actions={
          <Button asChild size="sm">
            <Link href="/pagos/nuevo">
              <Plus aria-hidden />
              Registrar
            </Link>
          </Button>
        }
      />

      <ChipRow className="mb-4" data-testid="payment-filters">
        {FILTERS.map((item) => (
          <Chip
            key={item.value}
            href={href({ filtro: item.value === 'todos' ? null : item.value })}
            selected={filter === item.value}
          >
            {item.label}
          </Chip>
        ))}
        {params.mes || filter !== 'todos' ? (
          <Link href="/pagos" className="inline-flex h-9 shrink-0 items-center gap-1 px-2 text-sm text-accent">
            <X aria-hidden className="size-3.5" />
            Limpiar filtros
          </Link>
        ) : null}
      </ChipRow>

      {page.payments.length === 0 ? (
        <List>
          <EmptyState
            icon={<Receipt />}
            title={filter === 'todos' && !params.mes ? 'Todavía no has registrado ningún pago.' : 'No hay pagos con este filtro.'}
            description={filter === 'todos' ? 'Cuando cobres una cuota, anótalo aquí y se repartirá solo.' : undefined}
            action={
              <Button asChild size="sm" variant={filter === 'todos' ? 'primary' : 'secondary'}>
                <Link href={filter === 'todos' ? '/pagos/nuevo' : '/pagos'}>{filter === 'todos' ? 'Registrar pago' : 'Ver todos'}</Link>
              </Button>
            }
          />
        </List>
      ) : (
        <>
          {/* Desktop: a table, because a column of amounts is for comparing. */}
          <div className="hidden overflow-hidden rounded-lg border border-border bg-surface md:block">
            <table className="w-full text-sm">
              <thead className="bg-surface-muted text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th scope="col" className="px-4 py-2 font-medium">Fecha</th>
                  <th scope="col" className="px-4 py-2 font-medium">Método</th>
                  <th scope="col" className="px-4 py-2 font-medium">Estado</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">Importe</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">Asignado</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">Disponible</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">Cuotas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {page.payments.map((payment) => (
                  <tr key={payment.id} className={cn('hover:bg-surface-muted', payment.status === 'VOIDED' && 'opacity-60')}>
                    <td className="px-4 py-2.5">
                      <Link href={`/pagos/${payment.id}`} prefetch={false} className="font-medium text-text hover:underline">
                        {formatPaymentDate(payment, session.timezone, 'compact')}
                      </Link>
                      {payment.date_precision === 'MONTH' ? <span className="block text-xs text-faint">{DAY_UNKNOWN_NOTE}</span> : null}
                      {payment.reference ? <span className="block text-xs text-faint">ref. {payment.reference}</span> : null}
                    </td>
                    <td className="px-4 py-2.5 text-muted">{payment.method ?? '—'}</td>
                    <td className="px-4 py-2.5">
                      <PaymentBadges payment={payment} />
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Money value={payment.kind === 'REFUND' ? -(payment.amount_minor + payment.extra_minor) : payment.amount_minor + payment.extra_minor} colored={payment.kind === 'REFUND'} className="font-semibold" />
                      {payment.extra_minor > 0 ? <span className="block text-xs text-muted">incl. extra {formatMoney(payment.extra_minor)}</span> : null}
                    </td>
                    <td className="px-4 py-2.5 text-right text-muted">{payment.kind === 'PAYMENT' ? <Money value={payment.allocated_minor} /> : '—'}</td>
                    <td className={cn('px-4 py-2.5 text-right', payment.unallocated_minor > 0 ? 'text-accent' : 'text-muted')}>
                      {payment.kind === 'PAYMENT' ? <Money value={payment.unallocated_minor} /> : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right text-muted tabular">{payment.kind === 'PAYMENT' ? payment.week_count : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Phone: rows. */}
          <List className="md:hidden">
            {page.payments.map((payment) => (
              <Row
                key={payment.id}
                href={`/pagos/${payment.id}`}
                leading={payment.kind === 'REFUND' ? <RotateCcw aria-hidden /> : <Receipt aria-hidden />}
                title={
                  <span className="flex items-center gap-2">
                    <Money value={payment.kind === 'REFUND' ? -(payment.amount_minor + payment.extra_minor) : payment.amount_minor + payment.extra_minor} colored={payment.kind === 'REFUND'} />
                    {payment.extra_minor > 0 ? <span className="text-xs font-normal text-muted">incl. extra {formatMoney(payment.extra_minor)}</span> : null}
                  </span>
                }
                subtitle={
                  <span className="flex flex-col gap-1">
                    <span>
                      {formatPaymentDate(payment, session.timezone, 'compact')}
                      {payment.method ? ` · ${payment.method}` : ''}
                      {payment.kind === 'PAYMENT' && payment.week_count > 0 ? ` · ${payment.week_count} cuota${payment.week_count > 1 ? 's' : ''}` : ''}
                    </span>
                    <PaymentBadges payment={payment} />
                  </span>
                }
                trailing={
                  payment.kind === 'PAYMENT' && payment.unallocated_minor > 0 ? (
                    <span className="text-xs text-accent">
                      <Money value={payment.unallocated_minor} /> libres
                    </span>
                  ) : null
                }
              />
            ))}
          </List>

          <Pager
            shown={page.payments.length}
            total={page.total}
            noun="pagos"
            nextHref={page.nextCursor ? withParams('/pagos', params, { cursor: page.nextCursor }) : null}
          />
        </>
      )}
    </PageContainer>
  );
}
