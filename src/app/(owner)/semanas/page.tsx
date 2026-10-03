import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarDays, CalendarRange, CalendarX2, LayoutGrid, List as ListIcon, X } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatMonthTitle, todayInWorkspace } from '@/shared/dates';
import { Badge, Button, Chip, ChipRow, EmptyState, List, PageContainer, PageHeader } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import { withParams } from '@/shared/ui/query-params';
import { getWeeksPage } from '@/modules/weeks/queries';
import { WeekList } from '@/modules/weeks/components/week-list';
import { WeekCards } from '@/modules/weeks/components/week-cards';
import { MonthPicker } from '@/modules/weeks/components/month-picker';

export const metadata: Metadata = { title: 'Cuotas' };
export const dynamic = 'force-dynamic';

const STATUS_FILTERS = [
  { value: undefined, label: 'Todas' },
  { value: 'PENDING', label: 'Pendientes' },
  { value: 'PARTIAL', label: 'Parciales' },
  { value: 'PAID', label: 'Pagadas' },
] as const;

type Params = { estado?: string; mes?: string; solo?: string; vista?: string };

export default async function WeeksPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requireOwnerPage();
  const filters = await searchParams;
  const onlyPending = filters.solo === 'pendientes';
  // The compact table stays the default; the cards read each report (a URL
  // parameter, so the view survives the filters and can be shared).
  const cards = filters.vista === 'tarjetas';
  const { weeks, months } = await getWeeksPage(
    session,
    { status: filters.estado, month: filters.mes, only: onlyPending ? 'pending' : undefined },
    { withReport: cards },
  );
  const anyFilter = Boolean(filters.estado || filters.mes || onlyPending);

  // Every chip keeps the other filters: `withParams` removes only what it is
  // told to remove and never falls back to the value being cleared (§18).
  const href = (patch: Record<string, string | null | undefined>) =>
    withParams('/semanas', filters, patch) as AppRoute;

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Cuotas"
        description="Tu histórico de cuotas y su estado de cobro."
        actions={
          <>
            <Button asChild variant="ghost" size="sm">
              <Link href="/dias-cancelados">
                <CalendarX2 aria-hidden />
                Días cancelados
              </Link>
            </Button>
            <Button asChild variant="secondary" size="sm">
              <Link href="/calendario">
                <CalendarRange aria-hidden />
                Calendario
              </Link>
            </Button>
          </>
        }
      />

      <ChipRow className="mb-4 items-center" data-testid="week-filters">
        {STATUS_FILTERS.map((filter) => (
          <Chip
            key={filter.label}
            href={href({ estado: filter.value ?? null, solo: null })}
            selected={(filters.estado ?? undefined) === filter.value && !onlyPending}
          >
            {filter.label}
          </Chip>
        ))}
        <Chip
          href={href({ solo: onlyPending ? null : 'pendientes', estado: null })}
          selected={onlyPending}
          tone="warning"
        >
          Solo con dinero pendiente
        </Chip>
      </ChipRow>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <MonthPicker months={months} value={filters.mes ?? ''} pathname="/semanas" params={filters} />
        {anyFilter ? (
          <Link href={(cards ? '/semanas?vista=tarjetas' : '/semanas') as AppRoute} className="inline-flex h-9 items-center gap-1 text-sm text-accent">
            <X aria-hidden className="size-3.5" />
            Limpiar filtros
          </Link>
        ) : null}
      </div>

      {weeks.length === 0 && !anyFilter ? (
        <List>
          <EmptyState
            icon={<CalendarDays />}
            title="Todavía no hay cuotas."
            description="Las cuotas de cada mes se generan solas el día 1 mientras el acuerdo esté activo."
          />
        </List>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 pb-3">
            <Badge>{weeks.length} cuotas</Badge>
            {filters.mes ? <Badge tone="accent">{formatMonthTitle(filters.mes)}</Badge> : null}
            <ChipRow wrap className="ml-auto" role="group" aria-label="Vista" data-testid="week-view">
              <Chip href={href({ vista: null })} selected={!cards}>
                <ListIcon aria-hidden className="size-3.5" />
                Lista
              </Chip>
              <Chip href={href({ vista: 'tarjetas' })} selected={cards}>
                <LayoutGrid aria-hidden className="size-3.5" />
                Tarjetas
              </Chip>
            </ChipRow>
          </div>
          {cards ? (
            <WeekCards weeks={weeks} today={todayInWorkspace(new Date(), session.timezone)} />
          ) : (
            <WeekList weeks={weeks} today={todayInWorkspace(new Date(), session.timezone)} />
          )}
        </>
      )}
    </PageContainer>
  );
}
