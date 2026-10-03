import { describe, expect, it } from 'vitest';
import { installmentBreakdown } from './breakdown';

const base = { starts_on: '2026-09-15', ends_on: '2026-09-21', amount_due_minor: 7500, allocated_minor: 0, cancelled_minor: 0, payments: [] };

const kinds = (segments: ReturnType<typeof installmentBreakdown>) => segments.map((s) => [s.kind, s.amount_minor]);

describe('installmentBreakdown', () => {
  it('an unpaid installment is one «pendiente» segment', () => {
    const segments = installmentBreakdown(base);
    expect(kinds(segments)).toEqual([['missing', 7500]]);
    expect(segments[0]!.percent).toBe(100);
  });

  it('tells money paid during the installment from an earlier payment, with the days', () => {
    const segments = installmentBreakdown({
      ...base,
      allocated_minor: 7500,
      payments: [
        { amount_minor: 2500, paid_on: '2026-09-10' },
        { amount_minor: 5000, paid_on: '2026-09-18' },
      ],
    });
    expect(kinds(segments)).toEqual([
      ['paid', 5000],
      ['advance', 2500],
    ]);
    // formatMoney separates the euro sign with a no-break space.
    expect(segments.map((s) => s.detail.replace(/\u00a0/g, ' '))).toEqual([
      'Pagado: 50,00 € · pago del 18 sept',
      'Cubierto con un pago anterior: 25,00 € · pago del 10 sept',
    ]);
  });

  it('shows the cancelled days and what is still missing, adding up to 100%', () => {
    const segments = installmentBreakdown({
      ...base,
      amount_due_minor: 5357,
      cancelled_minor: 2143,
      allocated_minor: 2000,
      payments: [{ amount_minor: 2000, paid_on: '2026-09-16' }],
    });
    expect(kinds(segments)).toEqual([
      ['paid', 2000],
      ['cancelled', 2143],
      ['missing', 3357],
    ]);
    expect(segments.reduce((sum, s) => sum + s.percent, 0)).toBeCloseTo(100, 6);
  });

  it('keeps what was paid beyond the installment apart', () => {
    const segments = installmentBreakdown({
      ...base,
      allocated_minor: 9000,
      payments: [{ amount_minor: 9000, paid_on: '2026-09-16' }],
    });
    expect(kinds(segments)).toEqual([
      ['paid', 7500],
      ['over', 1500],
    ]);
  });

  it('a fully cancelled installment is all days cancelled; nothing at all is no bar', () => {
    expect(kinds(installmentBreakdown({ ...base, amount_due_minor: 0, cancelled_minor: 7500 }))).toEqual([['cancelled', 7500]]);
    expect(installmentBreakdown({ ...base, amount_due_minor: 0 })).toEqual([]);
  });
});
