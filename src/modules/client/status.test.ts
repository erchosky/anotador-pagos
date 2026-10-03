import { describe, expect, it } from 'vitest';
import type { CoverageSummary } from '@/modules/coverage/coverage';
import { clientStatus } from './status';

function coverage(patch: Partial<CoverageSummary> = {}): CoverageSummary {
  return {
    today: '2026-09-26',
    weeks: 12,
    weeks_paid: 9,
    weeks_partial: 0,
    weeks_due: 0,
    paid_through: '2026-09-07',
    next_pending: null,
    current_week: null,
    current_month: null,
    outstanding_minor: 0,
    upcoming_minor: 7500,
    overpaid_minor: 0,
    credit_minor: 0,
    ...patch,
  };
}

const week = {
  id: 'w2',
  starts_on: '2026-09-08',
  ends_on: '2026-09-14',
  due_minor: 7500,
  allocated_minor: 0,
  outstanding_minor: 7500,
  status: 'PENDING' as const,
  due_on: '2026-09-15',
};

describe('clientStatus', () => {
  it('says one overdue installment by its dates and amount, and opens its month', () => {
    const status = clientStatus({
      coverage: coverage({ weeks_due: 1, next_pending: week, outstanding_minor: 7500 }),
      pendingSignatures: [{ payment_id: 'p1' }],
      pendingDayCancellations: [],
    });
    expect(status).toMatchObject({ tone: 'warning', action: { label: 'Ver la cuota', href: '/cliente/calendario?mes=2026-09' } });
    expect(status!.text).toMatch(/1 cuota vencida: la del 8 – 14 sept/);
    expect(status!.text).toMatch(/75,00/);
  });

  it('adds several overdue installments up', () => {
    const status = clientStatus({
      coverage: coverage({ weeks_due: 2, next_pending: week, outstanding_minor: 15000 }),
      pendingSignatures: [],
      pendingDayCancellations: [],
    });
    expect(status!.text).toMatch(/2 cuotas vencidas: 150,00/);
    expect(status!.action!.label).toBe('Ver las cuotas');
  });

  it('puts a signature before days not charged, and names the payment when there is one', () => {
    expect(
      clientStatus({ coverage: coverage(), pendingSignatures: [{ payment_id: 'p1' }], pendingDayCancellations: [{ id: 't1' }] }),
    ).toMatchObject({ tone: 'accent', text: 'Tienes 1 pago por confirmar.', action: { href: '/cliente/pagos/p1/confirmar' } });
    expect(
      clientStatus({ coverage: coverage(), pendingSignatures: [{ payment_id: 'a' }, { payment_id: 'b' }], pendingDayCancellations: [] })!.action!.href,
    ).toBe('/cliente/pagos?filtro=por-confirmar');
    expect(clientStatus({ coverage: coverage(), pendingSignatures: [], pendingDayCancellations: [{ id: 't1' }] })).toMatchObject({
      tone: 'accent',
      action: { href: '/cliente/dias-cancelados/t1' },
    });
  });

  it('is «al día» with nothing pending, and says nothing before the first installment', () => {
    expect(clientStatus({ coverage: coverage(), pendingSignatures: [], pendingDayCancellations: [] })).toEqual({
      tone: 'positive',
      text: 'Estás al día: no tienes nada pendiente.',
      action: null,
    });
    expect(clientStatus({ coverage: coverage({ weeks: 0 }), pendingSignatures: [], pendingDayCancellations: [] })).toBeNull();
    expect(clientStatus({ coverage: null, pendingSignatures: [], pendingDayCancellations: [] })).toBeNull();
  });
});
