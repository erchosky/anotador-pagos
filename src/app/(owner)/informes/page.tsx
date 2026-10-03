import type { Metadata } from 'next';
import { Suspense } from 'react';
import {
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Lock,
  Package,
} from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { addMonths, formatMonth, formatMonthShort, formatMonthTitle, formatShortDate, monthKeyOf, todayInWorkspace } from '@/shared/dates';
import { formatMoney, formatNumber } from '@/shared/money';
import { Badge, BreakdownBars, Card, CardContent, Chip, ChipRow, ComparisonBars, List, Metric, Money, PageContainer, PageHeader, Row, Section, SkeletonList, TrendLine } from '@/shared/ui';
import { getAnalytics, RANGE_LABELS, type RangeKey } from '@/modules/analytics/queries';

export const metadata: Metadata = { title: 'Informes' };
export const dynamic = 'force-dynamic';

const RANGES = Object.keys(RANGE_LABELS) as RangeKey[];

/** The series carries `YYYY-MM-01`; the axis wants "ene". */
function shortMonth(month: string): string {
  return formatMonthShort(monthKeyOf(month));
}

function DownloadRow({
  href,
  icon,
  title,
  description,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <a href={href} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-muted">
      <span className="shrink-0 text-muted [&_svg]:size-[18px]">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-muted">{description}</span>
      </span>
      <Download aria-hidden className="size-4 shrink-0 text-faint" />
    </a>
  );
}

async function Content({ rangeKey }: { rangeKey: RangeKey }) {
  const session = await requireOwnerPage();
  const data = await getAnalytics(session, rangeKey);

  const today = todayInWorkspace(new Date(), session.timezone);
  const previousMonth = monthKeyOf(addMonths(today, -1));
  const year = today.slice(0, 4);

  const series = data.series.slice(-12);
  const onTimeShare =
    data.health.weeks_paid > 0 ? Math.round((data.health.weeks_on_time / data.health.weeks_paid) * 100) : null;

  return (
    <>
      <ChipRow className="mb-4">
        {RANGES.map((key) => (
          <Chip
            key={key}
            href={(key === 'trimestre' ? '/informes' : `/informes?rango=${key}`) as '/informes'}
            selected={data.range.key === key}
          >
            {RANGE_LABELS[key]}
          </Chip>
        ))}
      </ChipRow>

      <Card>
        <CardContent className="space-y-4">
          <p className="text-xs text-muted">
            {formatShortDate(data.range.from)} – {formatShortDate(data.range.to)}
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Metric label="Generado" value={data.totals.generated_minor} />
            <Metric label="Pagado" value={data.totals.collected_minor} tone="positive" />
            <Metric
              label="Pendiente"
              value={data.totals.outstanding_minor}
              tone={data.totals.outstanding_minor > 0 ? 'warning' : 'muted'}
            />
            <Metric label="Gastos" value={data.totals.expenses_minor} />
          </div>
          {data.totals.overpaid_minor > 0 ? (
            <p className="text-xs text-info">
              Pagado de más en alguna cuota: {formatMoney(data.totals.overpaid_minor)}. Ese exceso no cubre otras
              cuotas; «Cobrado» nunca supera lo que cada cuota debía.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Section title="¿Me pagan lo que genero?">
        <Card>
          <CardContent>
            <ComparisonBars
              points={series.map((point) => ({
                label: shortMonth(point.month),
                primary: point.generated_minor,
                secondary: point.collected_minor,
              }))}
              primaryLabel="Generado"
              secondaryLabel="Pagado"
              caption="Importe generado frente a importe cobrado, por mes"
            />
          </CardContent>
        </Card>
      </Section>

      <Section title="¿Entra más de lo que sale?">
        <Card>
          <CardContent className="space-y-4">
            <ComparisonBars
              points={series.map((point) => ({
                label: shortMonth(point.month),
                primary: point.income_minor,
                secondary: point.expenses_minor,
              }))}
              primaryLabel="Ingresos"
              secondaryLabel="Gastos"
              caption="Ingresos frente a gastos, por mes"
            />
            <div className="border-t border-border pt-3">
              <p className="pb-2 text-xs text-muted">Resultado neto de cada mes</p>
              <TrendLine
                points={series.map((point) => ({ label: shortMonth(point.month), value: point.net_minor }))}
                caption="Resultado neto por mes"
              />
            </div>
          </CardContent>
        </Card>
      </Section>

      <Section title="¿En qué se me va?">
        <Card>
          <CardContent>
            <BreakdownBars
              items={data.expensesByCategory.map((row) => ({
                id: row.id,
                label: row.name,
                amount: row.amount_minor,
              }))}
              caption="Gastos por categoría"
              emptyMessage="No has registrado gastos en este periodo."
            />
          </CardContent>
        </Card>
      </Section>

      <Section title="Cómo va el acuerdo">
        <Card>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <p className="text-xs text-muted">Cuotas cobradas</p>
                <p className="tabular text-md font-semibold">
                  {data.health.weeks_paid}
                  <span className="text-sm font-normal text-muted"> / {data.health.weeks_total}</span>
                </p>
              </div>
              <div>
                <p className="text-xs text-muted">A tiempo</p>
                <p className="tabular text-md font-semibold">{onTimeShare === null ? '—' : `${onTimeShare}%`}</p>
              </div>
              <div>
                <p className="text-xs text-muted">Retraso medio</p>
                <p className="tabular text-md font-semibold">
                  {data.health.average_delay_days === null
                    ? '—'
                    : `${formatNumber(data.health.average_delay_days)} días`}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted">Mayor retraso</p>
                <p className="tabular text-md font-semibold">
                  {data.health.longest_delay_days === null
                    ? '—'
                    : `${formatNumber(data.health.longest_delay_days)} días`}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <Badge tone={data.health.weeks_outstanding > 0 ? 'warning' : 'positive'}>
                {data.health.weeks_outstanding} pendientes
              </Badge>
              <span className="text-sm text-muted">
                Pendiente ahora mismo: <Money value={data.health.outstanding_minor} className="font-medium text-text" />
              </span>
            </div>
          </CardContent>
        </Card>
      </Section>

      <Section title="Cierre">
        <List>
          <Row
            href="/informes/cierre"
            leading={<Lock aria-hidden />}
            title="Cierre mensual"
            subtitle={`Revisar y cerrar ${formatMonth(previousMonth)}`}
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
        </List>
      </Section>

      <Section title="Descargar">
        <List>
          <DownloadRow
            href={`/api/exportar/informe-mensual?mes=${previousMonth}`}
            icon={<FileText aria-hidden />}
            title="Informe del mes (PDF)"
            description={`${formatMonthTitle(previousMonth)} · lo mismo que ve tu cliente`}
          />
          <DownloadRow
            href={`/api/exportar/finanzas?mes=${previousMonth}`}
            icon={<FileText aria-hidden />}
            title="Finanzas del mes (PDF)"
            description="Privado: incluye tus gastos y saldos"
          />
          <DownloadRow
            href={`/api/exportar/libro?desde=${year}-01-01&hasta=${today}`}
            icon={<FileSpreadsheet aria-hidden />}
            title="Libro completo (XLSX)"
            description={`Nueve hojas con todo lo de ${year}`}
          />
          <DownloadRow
            href={`/api/exportar/csv?vista=movimientos&desde=${year}-01-01&hasta=${today}`}
            icon={<FileSpreadsheet aria-hidden />}
            title="Movimientos (CSV)"
            description="Para abrir en Excel o Numbers"
          />
          <DownloadRow
            href="/api/exportar/copia"
            icon={<Package aria-hidden />}
            title="Copia de seguridad (ZIP)"
            description="Todos tus datos, legibles sin esta aplicación"
          />
        </List>
      </Section>
    </>
  );
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ rango?: string }> }) {
  const { rango } = await searchParams;
  const rangeKey = (RANGES as string[]).includes(rango ?? '') ? (rango as RangeKey) : 'trimestre';

  return (
    <PageContainer width="wide">
      <PageHeader title="Informes" description="Cómo va el dinero, mes a mes." />
      <Suspense fallback={<SkeletonList rows={5} />}>
        <Content rangeKey={rangeKey} />
      </Suspense>
    </PageContainer>
  );
}
