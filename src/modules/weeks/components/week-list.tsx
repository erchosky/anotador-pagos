import Link from 'next/link';
import { MessageCircle } from 'lucide-react';
import { differenceInDays, formatMonthTitle, formatWeekRange, installmentIndex, monthKeyOf } from '@/shared/dates';
import { Badge, List, Money, cn } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import type { DateOnly } from '@/shared/dates';
import { installmentState } from '@/modules/coverage/coverage';
import { InstallmentRow, InstallmentStateBadge } from '@/modules/coverage/components/installment-timeline';
import type { WeekListItem } from '../types';

export function PublicationBadge({ week }: { week: WeekListItem }) {
  if (week.has_unpublished_changes && week.is_published) return <Badge tone="warning">Cambios sin publicar</Badge>;
  if (week.has_unpublished_changes) return <Badge tone="warning">Borrador</Badge>;
  if (!week.is_published) return <Badge>Sin informe</Badge>;
  return <Badge tone="positive">Publicada</Badge>;
}

/**
 * Installments are a continuous timeline, grouped by month. On a desktop they
 * are a table — a column of amounts is for comparing — and on a phone, the
 * same rows the dashboard and the calendar use (§32).
 */
export function WeekList({
  weeks,
  today,
  basePath = '/semanas',
}: {
  weeks: WeekListItem[];
  /** The workspace's today: what tells a pending installment from an overdue one. */
  today: DateOnly;
  basePath?: '/semanas' | '/cliente/semanas';
}) {
  const groups = new Map<string, WeekListItem[]>();
  for (const week of weeks) {
    const key = monthKeyOf(week.month_key);
    const bucket = groups.get(key);
    if (bucket) bucket.push(week);
    else groups.set(key, [week]);
  }
  const isOwner = basePath === '/semanas';

  return (
    <div className="space-y-6">
      {[...groups.entries()].map(([month, items]) => (
        <section key={month} className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">{formatMonthTitle(month)}</h2>

          <div className="hidden overflow-hidden rounded-lg border border-border bg-surface md:block">
            <table className="w-full text-sm">
              <thead className="bg-surface-muted text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th scope="col" className="px-4 py-2 font-medium">Cuota</th>
                  <th scope="col" className="px-4 py-2 font-medium">Cobro</th>
                  {isOwner ? <th scope="col" className="px-4 py-2 font-medium">Informe</th> : null}
                  <th scope="col" className="px-4 py-2 text-right font-medium">Importe</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">Pagado</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">Pendiente</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((week) => (
                  <tr key={week.id} className={cn('hover:bg-surface-muted', week.status === 'VOID' && 'opacity-60')}>
                    <td className="px-4 py-2.5">
                      <Link href={`${basePath}/${week.id}` as AppRoute} prefetch={false} className="font-medium hover:underline">
                        {formatWeekRange(week)}
                      </Link>
                      <span className="block text-xs text-faint">
                        {/* The range is already the link: this line says which of the four it is. */}
                        Cuota {installmentIndex(week.starts_on)} de 4 · {differenceInDays(week.ends_on, week.starts_on) + 1} días
                        {week.comment_count > 0 ? (
                          <span className="ml-2 inline-flex items-center gap-0.5">
                            <MessageCircle aria-hidden className="size-3" />
                            {week.comment_count}
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <InstallmentStateBadge state={installmentState(week, today)} />
                    </td>
                    {isOwner ? (
                      <td className="px-4 py-2.5">
                        <PublicationBadge week={week} />
                      </td>
                    ) : null}
                    <td className="px-4 py-2.5 text-right">
                      <Money value={week.amount_due_minor} className="font-semibold" />
                    </td>
                    <td className="px-4 py-2.5 text-right text-positive">
                      <Money value={week.allocated_minor} />
                    </td>
                    <td className={cn('px-4 py-2.5 text-right', week.outstanding_minor > 0 ? 'text-warning' : 'text-muted')}>
                      <Money value={week.outstanding_minor} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <List className="md:hidden">
            {items.map((week) => (
              <InstallmentRow
                key={week.id}
                installment={week}
                today={today}
                href={`${basePath}/${week.id}`}
                trailing={
                  <div className="flex flex-col items-end gap-1">
                    <Money value={week.amount_due_minor} className="text-sm font-semibold" />
                    <span className="flex items-center gap-1.5">
                      {isOwner ? <PublicationBadge week={week} /> : null}
                      {week.comment_count > 0 ? (
                        <span className="inline-flex items-center gap-0.5 text-xs text-muted">
                          <MessageCircle aria-hidden className="size-3" />
                          {week.comment_count}
                        </span>
                      ) : null}
                    </span>
                  </div>
                }
              />
            ))}
          </List>
        </section>
      ))}

      {weeks.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted">
          No hay cuotas con este filtro.{' '}
          <Link href={basePath as AppRoute} className="text-accent">
            Quitar filtros
          </Link>
        </p>
      ) : null}
    </div>
  );
}
