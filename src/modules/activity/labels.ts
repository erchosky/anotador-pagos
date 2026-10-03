/**
 * What each audit event is called on the Actividad screen. Every event type
 * the database writes (`app.log_audit`) must have a label here:
 * `labels.test.ts` reads the schema and fails when one is missing, because
 * the fallback — the raw `thing.happened` code — is not something a person
 * should read.
 */
export const ACTIVITY_LABELS: Record<string, string> = {
  'payment.created': 'Pago registrado',
  'payment.refunded': 'Reembolso',
  'payment.voided': 'Pago anulado',
  'refund.voided': 'Reembolso anulado',
  'payment.reallocated': 'Reparto de pago modificado',
  'payment.imported': 'Pago histórico importado',
  'payment_confirmation.requested': 'Confirmación solicitada',
  'payment_confirmation.confirmed': 'Pago confirmado por el cliente',
  'payment_confirmation.revoked': 'Confirmación retirada',
  'attachment.linked': 'Archivo adjuntado',
  'attachment.unlinked': 'Archivo quitado',
  'attachment.unshared': 'Archivo vuelve a ser privado',
  'week.published': 'Cuota publicada',
  'week.withdrawn': 'Publicación retirada',
  'period.generated': 'Cuotas generadas',
  'period.voided': 'Cuota anulada',
  'expense.created': 'Gasto registrado',
  'income.created': 'Ingreso registrado',
  'transfer.created': 'Transferencia',
  'account.created': 'Cuenta creada',
  'account.adjusted': 'Conciliación',
  'rate.changed': 'Tarifa actualizada',
  'agreement.paused': 'Acuerdo pausado',
  'agreement.resumed': 'Acuerdo reanudado',
  'month.closed': 'Mes cerrado',
  'month.reopened': 'Mes reabierto',
  'invitation.created': 'Invitación creada',
  'invitation.redeemed': 'Invitación aceptada',
  'attachment.created': 'Archivo subido',
  'attachment.shared': 'Archivo compartido',
  'attachment.deleted': 'Archivo eliminado',
  'workspace.created': 'Espacio creado',
  'transaction.voided': 'Movimiento anulado',
  'expense.voided': 'Gasto anulado',
  'income.voided': 'Ingreso anulado',
  'attachment.restored': 'Archivo recuperado',
  'history.settled': 'Histórico aplicado a las cuotas',
  'payment.extra_added': 'Extra añadido por el cliente',
  'payment.precision_set': 'Precisión de fecha actualizada',
  'payment_confirmation.link_requested': 'El cliente pide un enlace nuevo',
  'receipt_link.created': 'Enlace de recibo creado',
  'receipt_link.revoked': 'Enlace de recibo retirado',
  'system.mode_changed': 'Modo operativo cambiado',
  'day_cancellation.requested': 'Días cancelados, pendientes de firma',
  'day_cancellation.confirmed': 'Días cancelados firmados por el cliente',
  'day_cancellation.withdrawn': 'Días cancelados retirados sin firmar',
  'day_cancellation.annulled': 'Días cancelados anulados',
  'payment_notice.submitted': 'El cliente avisa de un pago',
  'payment_notice.resolved': 'Aviso de pago registrado',
  'payment_notice.dismissed': 'Aviso de pago descartado',
  'agreement.ended': 'Acuerdo finalizado',
  'agreement.reopened': 'Acuerdo reabierto',
};

/** The label, or the code made readable if a label is somehow missing. */
export function activityLabel(eventType: string): string {
  const label = ACTIVITY_LABELS[eventType];
  if (label) return label;
  const text = eventType.replace(/[._]/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
