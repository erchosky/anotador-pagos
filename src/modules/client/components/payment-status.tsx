import { Badge } from '@/shared/ui';
import type { ClientPaymentStatus } from '../queries';

/**
 * One vocabulary for a payment's state, used by the list, the detail and the
 * home page alike. Sober on purpose: the colour carries the urgency and the
 * word carries the meaning, so neither has to be read twice on a phone.
 */
const STATUS = {
  PENDING_CONFIRMATION: { label: 'Pendiente de confirmar', tone: 'warning' },
  CONFIRMED: { label: 'Confirmado', tone: 'positive' },
  PARTIALLY_REFUNDED: { label: 'Reembolsado en parte', tone: 'warning' },
  REFUNDED: { label: 'Reembolsado', tone: 'danger' },
  VOIDED: { label: 'Anulado', tone: 'danger' },
  RECORDED: { label: 'Registrado', tone: 'neutral' },
} as const satisfies Record<ClientPaymentStatus, { label: string; tone: 'neutral' | 'positive' | 'warning' | 'danger' }>;

export function PaymentStatusBadge({ status }: { status: ClientPaymentStatus }) {
  const { label, tone } = STATUS[status];
  return <Badge tone={tone}>{label}</Badge>;
}

/** "Efectivo" and "PayPal" read better than a method code nobody chose. */
export function methodLabel(code: string | null, name: string | null): string {
  if (code === 'CASH') return 'Efectivo';
  if (code === 'PAYPAL') return 'PayPal';
  if (code === 'BANK_TRANSFER') return 'Transferencia';
  return name ?? 'Otro método';
}
