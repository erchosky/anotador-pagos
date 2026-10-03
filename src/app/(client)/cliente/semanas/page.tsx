import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarDays, MessageCircle } from 'lucide-react';
import { requireClientPage } from '@/shared/auth';
import { formatMonthTitle, formatWeekRange, monthKeyOf } from '@/shared/dates';
import {
  EmptyState,
  List,
  Money,
  PageContainer,
  PageHeader,
  Row,
  StatusBadge,
  cn,
} from '@/shared/ui';
import { listClientMonths, listClientWeeks } from '@/modules/client/queries';

export const metadata: Metadata = { title: 'Cuotas' };
export const dynamic = 'force-dynamic';

export default async function ClientWeeksPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string }>;
}) {
  const session = await requireClientPage();
  const { mes } = await searchParams;
  const [weeks, months] = await Promise.all([listClientWeeks(session, mes), listClientMonths(session)]);

  const groups = new Map<string, typeof weeks>();
  for (const week of weeks) {
    const key = monthKeyOf(week.month_key);
    const bucket = groups.get(key);
    if (bucket) bucket.push(week);
    else groups.set(key, [week]);
  }

  return (
    <PageContainer width="wide">
      <PageHeader title="Cuotas" description="El trabajo publicado, cuota a cuota." />

      {months.length > 1 ? (
        <div className="-mx-4 mb-4 flex gap-1.5 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0">
          <Link
            href="/cliente/semanas"
            className={cn(
              'shrink-0 rounded-full px-3 py-1.5 text-sm font-medium',
              !mes ? 'bg-accent text-accent-contrast' : 'bg-surface-muted text-muted hover:text-text',
            )}
          >
            Todas
          </Link>
          {months.slice(0, 8).map((month) => {
            const key = monthKeyOf(month.month_key);
            return (
              <Link
                key={key}
                href={`/cliente/semanas?mes=${key}` as '/cliente/semanas'}
                className={cn(
                  'shrink-0 rounded-full px-3 py-1.5 text-sm font-medium',
                  mes === key ? 'bg-accent text-accent-contrast' : 'bg-surface-muted text-muted hover:text-text',
                )}
              >
                {formatMonthTitle(key)}
              </Link>
            );
          })}
        </div>
      ) : null}

      {weeks.length === 0 ? (
        <List>
          <EmptyState
            icon={<CalendarDays />}
            title={mes ? 'No hay cuotas publicadas en ese mes.' : 'Todavía no hay ninguna cuota publicada.'}
            description={
              mes
                ? 'Prueba con otro mes.'
                : 'Cuando se publique la primera cuota, la verás aquí con todo el trabajo realizado.'
            }
            {...(mes
              ? {
                  action: (
                    <Link href="/cliente/semanas" className="text-sm text-accent">
                      Ver todas
                    </Link>
                  ),
                }
              : {})}
          />
        </List>
      ) : (
        <div className="space-y-6">
          {[...groups.entries()].map(([month, items]) => (
            <section key={month} className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">{formatMonthTitle(month)}</h2>
              <List>
                {items.map((week) => (
                  <Row
                    key={week.id}
                    href={`/cliente/semanas/${week.id}`}
                    title={formatWeekRange(week)}
                    subtitle={
                      <span className="flex items-center gap-1.5">
                        <StatusBadge status={week.status} />
                        {week.comment_count > 0 ? (
                          <span className="inline-flex items-center gap-0.5 text-xs text-muted">
                            <MessageCircle aria-hidden className="size-3" />
                            {week.comment_count}
                          </span>
                        ) : null}
                      </span>
                    }
                    trailing={
                      <div>
                        <Money value={week.amount_due_minor} className="block text-sm font-semibold" />
                        {week.outstanding_minor > 0 ? (
                          <span className="text-xs text-muted">
                            pendiente <Money value={week.outstanding_minor} />
                          </span>
                        ) : null}
                      </div>
                    }
                  />
                ))}
              </List>
            </section>
          ))}
        </div>
      )}
    </PageContainer>
  );
}
