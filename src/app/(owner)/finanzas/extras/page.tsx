import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, Gift, X } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { dateOnlyOf, formatCompactDate, formatMonthTitle, formatWeekRange } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import { Badge, Button, Card, CardContent, Chip, ChipRow, EmptyState, List, Metric, Money, PageContainer, PageHeader, Row } from '@/shared/ui';
import { getExtrasPage } from '@/modules/extras/queries';

export const metadata: Metadata = { title: 'Extras' };
export const dynamic = 'force-dynamic';

type Params = { mes?: string; anio?: string; metodo?: string };

/**
 * Every voluntary extra the CLIENT added when signing (0054), apart from the
 * debt: a payment's base covers installments, its extra covers nothing. The
 * figures come from `extras_summary`; the rows from `payment_extras`.
 */
export default async function ExtrasPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requireOwnerPage();
  const filters = await searchParams;
  const data = await getExtrasPage(session, { month: filters.mes, year: filters.anio, methodCode: filters.metodo });
  const anyFilter = Boolean(filters.mes || filters.anio || filters.metodo);

  const href = (patch: Partial<Record<keyof Params, string | null>>) => {
    const params = new URLSearchParams();
    const merged: Params = { ...filters, ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v ?? undefined])) };
    for (const [key, value] of Object.entries(merged)) if (value) params.set(key, value);
    const qs = params.toString();
    return (qs ? `/finanzas/extras?${qs}` : '/finanzas/extras') as '/finanzas/extras';
  };

  return (
    <PageContainer width="wide">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/finanzas">
            <ArrowLeft aria-hidden />
            Finanzas
          </Link>
        </Button>
      </div>
      <PageHeader title="Extras" description="Lo que el cliente añadió voluntariamente al firmar. No forma parte de la deuda ni cubre ninguna cuota." />

      <Card className="mb-4">
        <CardContent>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="extras-metrics">
            <Metric label="Extras este mes" value={data.summary.month_minor} tone="positive" />
            <Metric label="Extras este año" value={data.summary.year_minor} />
            <Metric label="Extras totales" value={data.summary.total_minor} />
            <div className="space-y-0.5">
              <p className="text-xs text-muted">Número de extras</p>
              <p className="text-md font-semibold tabular" data-testid="extras-count">
                {data.summary.count}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <ChipRow className="mb-4" data-testid="extras-filters">
        {data.years.map((year) => (
          <Chip key={year} href={href({ anio: filters.anio === year ? null : year, mes: null })} selected={filters.anio === year}>
            {year}
          </Chip>
        ))}
        {data.months.slice(0, 12).map((month) => (
          <Chip key={month} href={href({ mes: filters.mes === month ? null : month, anio: null })} selected={filters.mes === month}>
            {formatMonthTitle(month)}
          </Chip>
        ))}
        {data.methods.map((method) => (
          <Chip key={method.code} href={href({ metodo: filters.metodo === method.code ? null : method.code })} selected={filters.metodo === method.code}>
            {method.name}
          </Chip>
        ))}
        {anyFilter ? (
          <Link href="/finanzas/extras" className="inline-flex h-9 shrink-0 items-center gap-1 px-2 text-sm text-accent">
            <X aria-hidden className="size-3.5" />
            Limpiar filtros
          </Link>
        ) : null}
      </ChipRow>

      {data.rows.length === 0 ? (
        <List>
          <EmptyState
            icon={<Gift />}
            title={anyFilter ? 'No hay extras con este filtro.' : 'Todavía no hay ningún extra.'}
            description={anyFilter ? 'Prueba a quitar filtros.' : 'Cuando el cliente añada un extra al firmar un pago, aparecerá aquí.'}
          />
        </List>
      ) : (
        <List data-testid="extras-list">
          {data.rows.map((row) => {
            const net = row.extra_minor - row.extra_refunded_minor;
            return (
              <Row
                key={row.payment_id}
                href={`/pagos/${row.payment_id}`}
                leading={<Gift aria-hidden />}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span>
                      Extra <Money value={row.extra_minor} className="font-semibold" />
                    </span>
                    {row.status === 'VOIDED' ? <Badge>Anulado</Badge> : row.extra_refunded_minor >= row.extra_minor ? <Badge>Devuelto</Badge> : row.extra_refunded_minor > 0 ? <Badge tone="warning">Devuelto en parte</Badge> : <Badge tone="positive">Recibido</Badge>}
                  </span>
                }
                subtitle={
                  <span className="flex flex-col gap-0.5">
                    <span>
                      {formatCompactDate(dateOnlyOf(row.paid_at, session.timezone))}
                      {row.payment_method ? ` · ${row.payment_method}` : ''}
                      {row.periods.length > 0 ? ` · ${row.periods.map((p) => formatWeekRange(p)).join(', ')}` : ''}
                    </span>
                    <span>
                      Pago base {formatMoney(row.base_amount_minor)} · Extra {formatMoney(row.extra_minor)} · Total recibido {formatMoney(row.total_minor)}
                      {row.extra_refunded_minor > 0 ? ` · extra devuelto ${formatMoney(row.extra_refunded_minor)} (queda ${formatMoney(net)})` : ''}
                    </span>
                  </span>
                }
                trailing={<Money value={row.total_minor} className="text-sm font-semibold" />}
              />
            );
          })}
        </List>
      )}
    </PageContainer>
  );
}
