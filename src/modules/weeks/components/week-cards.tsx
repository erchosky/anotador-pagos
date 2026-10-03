import Link from 'next/link';
import { FileText, Image as ImageIcon, MessageCircle } from 'lucide-react';
import { differenceInDays, formatMonthTitle, formatWeekRange, installmentIndex, monthKeyOf } from '@/shared/dates';
import type { DateOnly } from '@/shared/dates';
import { Card, Money, cn } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import { installmentState } from '@/modules/coverage/coverage';
import { InstallmentStateBadge } from '@/modules/coverage/components/installment-timeline';
import type { WeekCardItem } from '../types';
import { PublicationBadge } from './week-list';
import { BreakdownBar } from './breakdown-bar';
import { installmentBreakdown } from '../breakdown';

/**
 * The detailed view of `/semanas`: one card per installment with what its
 * report says, for reading the months back rather than comparing amounts
 * (that is the list). Same grouping by month, same badges, same links.
 */
export function WeekCards({ weeks, today }: { weeks: WeekCardItem[]; today: DateOnly }) {
  const groups = new Map<string, WeekCardItem[]>();
  for (const week of weeks) {
    const key = monthKeyOf(week.month_key);
    const bucket = groups.get(key);
    if (bucket) bucket.push(week);
    else groups.set(key, [week]);
  }

  return (
    <div className="space-y-6" data-testid="week-cards">
      {[...groups.entries()].map(([month, items]) => (
        <section key={month} className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">{formatMonthTitle(month)}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((week) => (
              <li key={week.id}>
                <Card className={cn('relative flex h-full flex-col gap-3 p-4 hover:border-border-strong', week.status === 'VOID' && 'opacity-60')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link
                        href={`/semanas/${week.id}` as AppRoute}
                        prefetch={false}
                        // The whole card opens the installment; the link keeps its name for screen readers.
                        className="font-semibold after:absolute after:inset-0 after:content-[''] hover:underline"
                      >
                        {formatWeekRange(week)}
                      </Link>
                      <p className="text-xs text-faint">
                        Cuota {installmentIndex(week.starts_on)} de 4 · {differenceInDays(week.ends_on, week.starts_on) + 1} días
                      </p>
                    </div>
                    <InstallmentStateBadge state={installmentState(week, today)} />
                  </div>

                  <div className="flex-1 space-y-1">
                    {week.report_title || week.report_excerpt ? (
                      <>
                        {week.report_title ? <p className="line-clamp-1 text-sm font-medium">{week.report_title}</p> : null}
                        {week.report_excerpt ? <p className="line-clamp-3 text-sm text-muted">{week.report_excerpt}</p> : null}
                      </>
                    ) : (
                      <p className="flex items-center gap-1.5 text-sm text-faint">
                        <FileText aria-hidden className="size-3.5" />
                        {week.report_id ? 'El informe todavía no tiene texto.' : 'Sin informe todavía.'}
                      </p>
                    )}
                  </div>

                  <BreakdownBar
                    segments={installmentBreakdown(week)}
                    overdue={installmentState(week, today) === 'overdue'}
                  />

                  <dl className="grid grid-cols-3 gap-2 border-t border-border pt-3 text-xs">
                    <div>
                      <dt className="text-muted">Importe</dt>
                      <dd><Money value={week.amount_due_minor} className="text-sm font-semibold" /></dd>
                    </div>
                    <div>
                      <dt className="text-muted">Pagado</dt>
                      <dd className="text-positive"><Money value={week.allocated_minor} className="text-sm" /></dd>
                    </div>
                    <div>
                      <dt className="text-muted">Pendiente</dt>
                      <dd className={week.outstanding_minor > 0 ? 'text-warning' : 'text-muted'}>
                        <Money value={week.outstanding_minor} className="text-sm" />
                      </dd>
                    </div>
                  </dl>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    <PublicationBadge week={week} />
                    {week.report_images > 0 ? (
                      <span className="inline-flex items-center gap-0.5">
                        <ImageIcon aria-hidden className="size-3" />
                        {week.report_images} {week.report_images === 1 ? 'imagen' : 'imágenes'}
                      </span>
                    ) : null}
                    {week.comment_count > 0 ? (
                      <span className="inline-flex items-center gap-0.5">
                        <MessageCircle aria-hidden className="size-3" />
                        {week.comment_count} {week.comment_count === 1 ? 'comentario' : 'comentarios'}
                      </span>
                    ) : null}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {weeks.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted">
          No hay cuotas con este filtro.{' '}
          <Link href="/semanas" className="text-accent">
            Quitar filtros
          </Link>
        </p>
      ) : null}
    </div>
  );
}
