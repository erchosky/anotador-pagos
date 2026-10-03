import { formatWeekRange, monthKeyOf } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import type { CoverageSummary } from '@/modules/coverage/coverage';

/**
 * The one line at the top of the CLIENT's home: how things stand, and the
 * single thing to do about it. Pure, so the order of priorities is tested
 * rather than read off a component.
 *
 * Priority: money that is already owed, then a signature the OWNER is waiting
 * for, then days not charged waiting for a signature, then «al día». With no
 * installment yet there is nothing to say.
 */
export type ClientStatusTone = 'warning' | 'accent' | 'positive';

export interface ClientStatus {
  tone: ClientStatusTone;
  text: string;
  action: { label: string; href: string } | null;
}

export function clientStatus(input: {
  coverage: CoverageSummary | null;
  pendingSignatures: ReadonlyArray<{ payment_id: string }>;
  pendingDayCancellations: ReadonlyArray<{ id: string }>;
}): ClientStatus | null {
  const { coverage, pendingSignatures, pendingDayCancellations } = input;
  const overdue = coverage?.weeks_due ?? 0;

  if (coverage && overdue > 0) {
    const oldest = coverage.next_pending;
    const text =
      overdue === 1 && oldest
        ? `Tienes 1 cuota vencida: la del ${formatWeekRange(oldest)} (${formatMoney(coverage.outstanding_minor)}).`
        : `Tienes ${overdue} cuotas vencidas: ${formatMoney(coverage.outstanding_minor)} en total.`;
    return {
      tone: 'warning',
      text,
      // The calendar always opens; an installment's own page exists only once its report is published.
      action: {
        label: overdue === 1 ? 'Ver la cuota' : 'Ver las cuotas',
        href: oldest ? `/cliente/calendario?mes=${monthKeyOf(oldest.starts_on)}` : '/cliente/calendario',
      },
    };
  }

  if (pendingSignatures.length > 0) {
    const one = pendingSignatures.length === 1;
    return {
      tone: 'accent',
      text: one ? 'Tienes 1 pago por confirmar.' : `Tienes ${pendingSignatures.length} pagos por confirmar.`,
      action: {
        label: one ? 'Confirmar' : 'Verlos',
        href: one ? `/cliente/pagos/${pendingSignatures[0]!.payment_id}/confirmar` : '/cliente/pagos?filtro=por-confirmar',
      },
    };
  }

  if (pendingDayCancellations.length > 0) {
    const one = pendingDayCancellations.length === 1;
    return {
      tone: 'accent',
      text: one ? 'Tienes días cancelados por firmar.' : `Tienes ${pendingDayCancellations.length} tickets de días cancelados por firmar.`,
      action: { label: 'Revisar', href: one ? `/cliente/dias-cancelados/${pendingDayCancellations[0]!.id}` : '/cliente/dias-cancelados' },
    };
  }

  if (coverage && coverage.weeks > 0) {
    return { tone: 'positive', text: 'Estás al día: no tienes nada pendiente.', action: null };
  }
  return null;
}
