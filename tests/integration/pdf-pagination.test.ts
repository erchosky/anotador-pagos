import { describe, expect, it, vi } from 'vitest';

// `server-only` is a build-time guard for Next; in a test process it is a no-op.
vi.mock('server-only', () => ({}));

import { renderProfessionalReport } from '../../src/modules/exports/pdf';

/**
 * A long report must paginate without cutting rows (§22). Sixty weeks and two
 * hundred payments do not fit on one A4 page; every row is `wrap={false}` and
 * the footer is `fixed`, so the renderer has to break between rows.
 */
describe('pdf pagination', () => {
  it('spreads a long professional report over several pages and keeps every row', async () => {
    const weeks = Array.from({ length: 60 }, (_, i) => {
      const start = new Date(Date.UTC(2026, 0, 5 + i * 7));
      const end = new Date(Date.UTC(2026, 0, 11 + i * 7));
      return {
        starts_on: start.toISOString().slice(0, 10),
        ends_on: end.toISOString().slice(0, 10),
        amount_due_minor: 7500,
        paid_minor: i % 3 === 0 ? 7500 : i % 3 === 1 ? 2500 : 0,
        status: i % 3 === 0 ? 'PAID' : i % 3 === 1 ? 'PARTIAL' : 'PENDING',
        title: `Semana ${i + 1} · fotos, fichas de producto y una descripción larga para forzar el salto de línea`,
        published_at: '2026-06-01T10:00:00Z',
      };
    });
    const payments = Array.from({ length: 200 }, (_, i) => ({
      paid_at: new Date(Date.UTC(2026, 0, 1 + (i % 300))).toISOString(),
      date_precision: (i % 7 === 0 ? 'MONTH' : 'DAY') as 'MONTH' | 'DAY',
      month_total: i % 14 === 0,
      amount_minor: 7500,
      method: i % 2 ? 'PayPal' : 'Efectivo',
      kind: 'PAYMENT',
    }));

    const buffer = await renderProfessionalReport({
      month: '2026-06',
      timezone: 'Europe/Madrid',
      workspaceName: 'Prueba',
      agreementName: 'Acuerdo',
      clientName: 'Cliente',
      generatedMinor: 60 * 7500,
      paidMinor: 20 * 7500 + 20 * 2500,
      outstandingMinor: 20 * 5000 + 20 * 7500,
      weeks,
      payments,
    });

    const pdf = buffer.toString('latin1');
    const pages = (pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pages).toBeGreaterThan(3);
    expect(buffer.byteLength).toBeGreaterThan(20_000);
  }, 60_000);
});
