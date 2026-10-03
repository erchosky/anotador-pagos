import Link from 'next/link';
import { Banknote, ChevronRight, Receipt, Wallet } from 'lucide-react';
import { formatPaymentDate, formatWeekRange } from '@/shared/dates';
import { Button, Card, CardContent, Chip, ChipRow, EmptyState, List, Money } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import type { ClientPaymentFilter, ClientPaymentPage, ClientPaymentRow } from '../queries';
import { CLIENT_PAYMENT_FILTERS } from '../queries';
import { methodLabel, PaymentStatusBadge } from './payment-status';

const FILTER_LABELS: Record<ClientPaymentFilter, string> = {
  todos: 'Todos',
  'por-confirmar': 'Por confirmar',
  confirmados: 'Confirmados',
  reembolsados: 'Reembolsados',
};

const EMPTY: Record<ClientPaymentFilter, { title: string; description: string }> = {
  todos: {
    title: 'Todavía no tienes pagos registrados.',
    description: 'Cuando pagues una cuota y quede registrado, aparecerá aquí con su método y las cuotas que cubre.',
  },
  'por-confirmar': {
    title: 'No tienes nada que confirmar',
    description: 'Cuando te pidan confirmar un pago, lo verás aquí y también en Avisos.',
  },
  confirmados: {
    title: 'Aún no has confirmado ningún pago',
    description: 'Los pagos que firmes quedarán aquí, junto con el texto exacto que aceptaste.',
  },
  reembolsados: {
    title: 'No hay reembolsos',
    description: 'Si alguna vez se te devuelve parte de un pago, quedará registrado aquí.',
  },
};

/** "Efectivo" gets a note, PayPal a wallet: recognisable before it is read. */
function MethodIcon({ code }: { code: string | null }) {
  if (code === 'CASH') return <Banknote aria-hidden />;
  if (code === 'PAYPAL') return <Wallet aria-hidden />;
  return <Receipt aria-hidden />;
}

/** "Cuota 7 – 13 sep", or "3 cuotas · 31 ago – 20 sep" when it covers several. */
function weeksSummary(payment: ClientPaymentRow): string | null {
  if (payment.month_total) return 'Total del mes · anterior a la primera cuota registrada aquí';
  if (payment.historical) return 'Anterior a la primera cuota registrada aquí';
  if (payment.weeks.length === 0) return null;
  if (payment.weeks.length === 1) {
    return `Cuota ${formatWeekRange(payment.weeks[0]!)}`;
  }
  const first = payment.weeks[0]!;
  const last = payment.weeks[payment.weeks.length - 1]!;
  return `${payment.weeks.length} cuotas · ${formatWeekRange({ starts_on: first.starts_on, ends_on: last.ends_on })}`;
}

/**
 * The route map types literal paths, and a query string built at runtime is not
 * one of them; the base path is still checked, which is the part that can rot.
 */
function href(filter: ClientPaymentFilter, page: number): AppRoute {
  const params = new URLSearchParams();
  if (filter !== 'todos') params.set('filtro', filter);
  if (page > 1) params.set('pagina', String(page));
  const query = params.toString();
  return (query ? `/cliente/pagos?${query}` : '/cliente/pagos') as AppRoute;
}

/**
 * The history, as a phone shows it.
 *
 * The amount, the method and the state are the three things worth recognising
 * without opening anything, so they are the three that survive at 375 px: the
 * amount leads, the method and date sit under it, and the badge takes the
 * right-hand column where the eye already goes for money.
 */
export function ClientPaymentList({
  data,
  filter,
  timezone,
}: {
  data: ClientPaymentPage;
  filter: ClientPaymentFilter;
  timezone: string;
}) {
  return (
    <>
      <ChipRow aria-label="Filtrar pagos" className="pb-3">
        {CLIENT_PAYMENT_FILTERS.map((option) => (
          <Chip key={option} href={href(option, 1)} selected={option === filter} count={data.counts[option]}>
            {FILTER_LABELS[option]}
          </Chip>
        ))}
      </ChipRow>

      {data.payments.length === 0 ? (
        <Card>
          <CardContent className="p-0">
            <EmptyState
              icon={<Receipt />}
              title={EMPTY[filter].title}
              description={EMPTY[filter].description}
              action={
                filter === 'todos' ? null : (
                  <Button asChild variant="secondary" size="sm">
                    <Link href="/cliente/pagos">Ver todos los pagos</Link>
                  </Button>
                )
              }
            />
          </CardContent>
        </Card>
      ) : (
        <List>
          {data.payments.map((payment) => {
            const weeks = weeksSummary(payment);
            return (
              <Link
                key={payment.id}
                href={`/cliente/pagos/${payment.id}`}
                className="flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-surface-muted"
              >
                <span className="mt-0.5 shrink-0 text-muted [&_svg]:size-[18px]">
                  <MethodIcon code={payment.method_code} />
                </span>

                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <Money
                      value={payment.amount_minor}
                      className={
                        payment.is_voided
                          ? 'text-base font-semibold text-muted line-through'
                          : 'text-base font-semibold'
                      }
                    />
                    <span className="text-sm text-muted">{methodLabel(payment.method_code, payment.method_name)}</span>
                    {payment.extra_minor > 0 ? (
                      <span className="text-xs text-muted">
                        + extra <Money value={payment.extra_minor} />
                      </span>
                    ) : null}
                  </span>

                  <span className="mt-0.5 block truncate text-xs text-faint">
                    {formatPaymentDate(payment, timezone, 'compact')}
                    {weeks ? ` · ${weeks}` : ''}
                  </span>

                  <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <PaymentStatusBadge status={payment.status} />
                    {payment.refunded_minor > 0 && payment.status !== 'REFUNDED' ? (
                      <span className="text-xs text-muted">
                        −<Money value={payment.refunded_minor} /> devueltos
                      </span>
                    ) : null}
                  </span>
                </span>

                <ChevronRight aria-hidden className="mt-1 size-4 shrink-0 text-faint" />
              </Link>
            );
          })}
        </List>
      )}

      {data.pageCount > 1 ? (
        <nav aria-label="Páginas" className="flex items-center justify-between gap-3 pt-4">
          {data.page > 1 ? (
            <Button asChild variant="secondary" size="sm">
              <Link href={href(filter, data.page - 1)}>Más recientes</Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-xs text-muted">
            Página {data.page} de {data.pageCount}
          </span>
          {data.page < data.pageCount ? (
            <Button asChild variant="secondary" size="sm">
              <Link href={href(filter, data.page + 1)}>Más antiguos</Link>
            </Button>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </>
  );
}
