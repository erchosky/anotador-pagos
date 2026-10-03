import { DAY_UNKNOWN_NOTE, dateOnlyOf, formatLongDate, formatPaymentDate, formatWeekRange } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import type { ClientPaymentDetail } from './queries';

export interface ClientTimelineEvent {
  at: string;
  text: string;
  when: string;
}

/**
 * The payment's story from what the CLIENT can see (§15.1): received, applied
 * to weeks, signed, refunded, annulled. Built only from rows that exist; the
 * "applied" lines use the payment date because allocations carry no timestamp
 * in the CLIENT projection, and say so.
 */
export function clientPaymentTimeline(payment: ClientPaymentDetail, timezone: string): ClientTimelineEvent[] {
  const events: ClientTimelineEvent[] = [];
  events.push({
    at: payment.paid_at,
    text: payment.month_total
      ? `Total del mes recibido · ${formatMoney(payment.amount_minor)}`
      : `Pago recibido · ${formatMoney(payment.amount_minor)}`,
    when:
      payment.date_precision === 'MONTH'
        ? `${formatPaymentDate(payment, timezone)} · ${DAY_UNKNOWN_NOTE.toLowerCase()}`
        : formatLongDate(dateOnlyOf(payment.paid_at, timezone)),
  });

  for (const week of payment.weeks) {
    events.push({
      at: payment.paid_at,
      text: `${formatMoney(week.allocated_minor)} aplicados a la cuota ${formatWeekRange(week)}`,
      when: 'Reparto actual',
    });
  }

  for (const signature of [...payment.signatures].sort((a, b) => a.confirmed_at.localeCompare(b.confirmed_at))) {
    events.push({
      at: signature.confirmed_at,
      text: signature.request_revoked_at
        ? 'Confirmaste el pago (esa confirmación ya no está vigente)'
        : signature.matches_allocations === false
          ? 'Confirmaste el pago con un reparto anterior'
          : 'Confirmaste el pago',
      when: formatLongDate(dateOnlyOf(signature.confirmed_at, timezone)),
    });
  }

  if (payment.open_request_id && !payment.is_voided) {
    events.push({ at: new Date().toISOString(), text: 'Confirmación pendiente de tu firma', when: 'Ahora' });
  }

  for (const refund of [...payment.refunds].sort((a, b) => a.refunded_at.localeCompare(b.refunded_at))) {
    // Base and extra are returned apart (0054); the line says the whole of it.
    events.push({
      at: refund.refunded_at,
      text: `Devolución de ${formatMoney(refund.amount_minor + refund.extra_minor)}`,
      when: formatLongDate(dateOnlyOf(refund.refunded_at, timezone)),
    });
  }

  if (payment.is_voided) {
    events.push({ at: new Date().toISOString(), text: 'Pago anulado', when: 'Ya no cuenta como cobrado' });
  }

  return events;
}
