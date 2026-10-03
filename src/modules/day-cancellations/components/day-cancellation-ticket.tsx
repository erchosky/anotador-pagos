import { CalendarX2 } from 'lucide-react';
import { dateOnlyOf, formatDateTime, formatLongDate, formatWeekRange, type DateOnly } from '@/shared/dates';
import { Badge, Card, CardContent, Money } from '@/shared/ui';
import type { DayCancellation } from '../queries';
import { DAY_CANCELLATION_STATUS_LABELS, DAY_CANCELLATION_STATUS_TONES, type DayCancellationStatus } from '../status';

/** "el 21 de septiembre de 2026" or "del 21 al 27 de septiembre de 2026". */
export function describeDays(from: DateOnly, to: DateOnly): string {
  if (from === to) return formatLongDate(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `Del ${Number(from.slice(8, 10))} al ${formatLongDate(to)}`;
  return `Del ${formatLongDate(from)} al ${formatLongDate(to)}`;
}

export function DayCancellationStatusBadge({ status }: { status: DayCancellationStatus }) {
  return <Badge tone={DAY_CANCELLATION_STATUS_TONES[status]}>{DAY_CANCELLATION_STATUS_LABELS[status]}</Badge>;
}

/**
 * The ticket of days not charged, laid out the same for both sides: the
 * days, what is not charged, why, and which installments it comes off. The
 * reason is part of it on purpose: it is what both people will want to
 * remember months later.
 */
export function DayCancellationTicket({ ticket, timezone }: { ticket: DayCancellation; timezone: string }) {
  const struck = ticket.status === 'WITHDRAWN' || ticket.status === 'EXPIRED' || ticket.status === 'ANNULLED';

  return (
    <Card data-testid="day-cancellation-ticket">
      <CardContent className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted">
              <CalendarX2 aria-hidden className="size-3.5" />
              Días cancelados
            </p>
            <p className="text-lg font-semibold leading-snug">{describeDays(ticket.starts_on, ticket.ends_on)}</p>
          </div>
          <DayCancellationStatusBadge status={ticket.status} />
        </div>

        <div>
          <p className="text-xs text-muted">No se cobra</p>
          <Money
            value={ticket.amount_minor}
            className={struck ? 'block text-3xl font-semibold leading-tight line-through opacity-60' : 'block text-3xl font-semibold leading-tight'}
          />
        </div>

        <div className="rounded-sm bg-surface-muted px-3 py-2">
          <p className="text-xs text-muted">Motivo</p>
          <p className="text-sm">{ticket.reason}</p>
        </div>

        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-xs uppercase tracking-wide text-muted">Cuotas afectadas</p>
          <ul className="space-y-1.5">
            {ticket.lines.map((line) => (
              <li key={line.billing_period_id} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0">
                  Cuota {formatWeekRange(line)}
                  <span className="block text-xs text-muted">
                    {line.days_from === line.days_to
                      ? `Día ${Number(line.days_from.slice(8, 10))}`
                      : `Días ${formatWeekRange({ starts_on: line.days_from, ends_on: line.days_to })}`}
                    {' · '}la cuota era de <Money value={line.period_amount_due_minor} />
                  </span>
                </span>
                <span className="shrink-0 font-medium">
                  −<Money value={line.amount_minor} />
                </span>
              </li>
            ))}
          </ul>
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-border pt-3 text-xs">
          <dt className="text-muted">Registrado</dt>
          <dd>
            {formatDateTime(ticket.created_at, timezone)}
            {ticket.owner_name ? ` · ${ticket.owner_name}` : ''}
          </dd>
          {ticket.confirmed_at ? (
            <>
              <dt className="text-muted">Firmado</dt>
              <dd>
                {formatDateTime(ticket.confirmed_at, timezone)}
                {ticket.client_name ? ` · ${ticket.client_name}` : ''}
              </dd>
            </>
          ) : null}
          {ticket.status === 'PENDING' ? (
            <>
              <dt className="text-muted">Caduca</dt>
              <dd>{formatLongDate(dateOnlyOf(ticket.expires_at, timezone))}</dd>
            </>
          ) : null}
          {ticket.withdrawn_at ? (
            <>
              <dt className="text-muted">Retirado</dt>
              <dd>
                {formatDateTime(ticket.withdrawn_at, timezone)}
                {ticket.withdraw_reason ? ` · «${ticket.withdraw_reason}»` : ''}
              </dd>
            </>
          ) : null}
          {ticket.annulled_at ? (
            <>
              <dt className="text-muted">Anulado</dt>
              <dd>
                {formatDateTime(ticket.annulled_at, timezone)}
                {ticket.annul_reason ? ` · «${ticket.annul_reason}»` : ''}
              </dd>
            </>
          ) : null}
        </dl>
      </CardContent>
    </Card>
  );
}
