import { describe, expect, it } from 'vitest';
import { clientPaymentTimeline } from './timeline';
import type { ClientPaymentDetail } from './queries';

const base: ClientPaymentDetail = {
  id: 'p1',
  amount_minor: 7500,
  extra_minor: 1000,
  extra_refunded_minor: 500,
  paid_at: '2026-06-10T10:00:00.000Z',
  method_code: 'PAYPAL',
  method_name: 'PayPal',
  refunded_minor: 1500,
  allocated_minor: 6000,
  status: 'PARTIALLY_REFUNDED',
  is_voided: false,
  historical: false,
  date_precision: 'DAY',
  month_total: false,
  open_request_id: null,
  confirmed_at: null,
  weeks: [],
  refunds: [{ id: 'r1', amount_minor: 1500, extra_minor: 500, refunded_at: '2026-06-12T10:00:00.000Z' }],
  signatures: [],
};

describe('client payment timeline', () => {
  it('says the whole of a refund, base and extra together (0054)', () => {
    const refund = clientPaymentTimeline(base, 'Europe/Madrid').find((event) => event.text.startsWith('Devolución'));
    expect(refund?.text).toBe('Devolución de 20,00\u00a0€');
  });

  it('never invents a day for a month-only payment', () => {
    const [received] = clientPaymentTimeline({ ...base, date_precision: 'MONTH' }, 'Europe/Madrid');
    expect(received?.when).toMatch(/^Junio de 2026 · día exacto no disponible$/);
  });
});
