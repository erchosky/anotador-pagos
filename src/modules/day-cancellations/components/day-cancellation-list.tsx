import { CalendarX2 } from 'lucide-react';
import { formatDayMonth, formatWeekRange } from '@/shared/dates';
import { List, Money, Row } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import type { DayCancellation } from '../queries';
import { DayCancellationStatusBadge } from './day-cancellation-ticket';

/**
 * Tickets of days not charged as list rows, for the OWNER's list, an
 * installment's page and the CLIENT's screens alike. `basePath` is where one
 * opens: `/dias-cancelados` or `/cliente/dias-cancelados`.
 */
export function DayCancellationList({
  tickets,
  basePath,
}: {
  tickets: DayCancellation[];
  basePath: '/dias-cancelados' | '/cliente/dias-cancelados';
}) {
  return (
    <List>
      {tickets.map((ticket) => (
        <Row
          key={ticket.id}
          href={`${basePath}/${ticket.id}` as AppRoute}
          leading={<CalendarX2 aria-hidden />}
          title={
            ticket.starts_on === ticket.ends_on
              ? `Día ${formatDayMonth(ticket.starts_on)}`
              : `Días ${formatWeekRange(ticket)}`
          }
          subtitle={
            <>
              <Money value={ticket.amount_minor} /> · {ticket.reason}
            </>
          }
          trailing={<DayCancellationStatusBadge status={ticket.status} />}
        />
      ))}
    </List>
  );
}
