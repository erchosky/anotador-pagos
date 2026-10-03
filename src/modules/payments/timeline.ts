/**
 * The story of a payment, told from the audit trail (§15.1). Only recorded
 * events appear; anything not in the trail is not in the story.
 */
export interface PaymentEvent {
  at: string;
  event: string;
  summary: string | null;
}

const LABELS: Record<string, string> = {
  'payment.created': 'Pago recibido',
  'payment.imported': 'Pago histórico importado',
  'payment.reallocated': 'Reparto entre cuotas modificado',
  'payment.refunded': 'Reembolso registrado',
  'refund.voided': 'Reembolso anulado',
  'payment.voided': 'Pago anulado',
  'payment_confirmation.requested': 'Confirmación solicitada al cliente',
  'payment_confirmation.confirmed': 'Confirmado por el cliente',
  'payment_confirmation.revoked': 'Solicitud de confirmación retirada',
  'attachment.linked': 'Comprobante adjuntado',
  'attachment.unlinked': 'Comprobante quitado',
  'attachment.shared': 'Comprobante compartido con el cliente',
  'attachment.unshared': 'Comprobante vuelve a ser privado',
};

const WITH_FIGURE = new Set(['payment.created', 'payment.imported', 'payment.refunded', 'payment_confirmation.requested']);

export function describePaymentEvent(event: PaymentEvent): string | null {
  const label = LABELS[event.event];
  if (!label) return event.summary;
  // The summary carries the figure ("Pago de 75,00 €"); the label carries the meaning.
  const figure = event.summary?.match(/\d[\d.,]*\s*€/)?.[0]?.replace(/(\d)\.(\d{2})\s*€/, '$1,$2 €');
  return WITH_FIGURE.has(event.event) && figure ? `${label} · ${figure}` : label;
}
