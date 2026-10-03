import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asServiceAs, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Money received before the first billing period (mission §28): imported
 * through `import_historical_payment`, idempotent by reference, never
 * allocated, never credit, and visible in the month figures by method with
 * nothing hardcoded anywhere.
 */
type Precision = 'DAY' | 'MONTH';

async function importPayment(
  world: World,
  reference: string,
  amount: number,
  method: string,
  account: string,
  paidAt: string,
  precision: Precision = 'DAY',
  monthTotal = false,
) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{
      r: { payment_id: string; allocated_minor: number; unallocated_minor: number; date_precision: Precision; month_total: boolean };
    }>('select public.import_historical_payment($1, $2::bigint, $3::timestamptz, $4, $5, $6, $7, $8, $9) as r', [
      world.agreementId,
      amount,
      paidAt,
      method,
      account,
      reference,
      'Importado',
      precision,
      monthTotal,
    ]);
    return rows[0]!.r;
  });
}

describe('historical import', () => {
  let world: World;

  beforeEach(async () => {
    // The agreement starts in September; the money arrived in July and August.
    world = await setupWorld({ startsOn: '2026-09-14' });
  });

  it('records the money by month and method, applies it to no week and counts it as no credit', async () => {
    // A month whose total by method is known but not its individual payments…
    await importPayment(world, 'HIST-2026-07-PAYPAL', 15000, world.methods.paypal, world.accounts.paypal, '2026-07-31T10:00:00Z', 'MONTH', true);
    await importPayment(world, 'HIST-2026-07-CASH', 15000, world.methods.cash, world.accounts.cash, '2026-07-31T10:00:00Z', 'MONTH', true);
    // …and a month whose individual payments are known but not their days.
    await importPayment(world, 'HIST-2026-08-PAYPAL-75', 7500, world.methods.paypal, world.accounts.paypal, '2026-08-31T10:00:00Z', 'MONTH');
    await importPayment(world, 'HIST-2026-08-CASH-75', 7500, world.methods.cash, world.accounts.cash, '2026-08-31T10:00:00Z', 'MONTH');
    await importPayment(world, 'HIST-2026-08-CASH-100', 10000, world.methods.cash, world.accounts.cash, '2026-08-31T10:00:00Z', 'MONTH');
    const last = await importPayment(world, 'HIST-2026-08-PAYPAL-50', 5000, world.methods.paypal, world.accounts.paypal, '2026-08-31T10:00:00Z', 'MONTH');
    expect(last.allocated_minor).toBe(0);
    expect(last.unallocated_minor).toBe(0);
    expect(last.date_precision).toBe('MONTH');
    expect(last.month_total).toBe(false);

    const stored = await asService((client) =>
      client.query<{ reference: string; date_precision: string; month_total: boolean; description: string }>(
        `select p.reference, p.date_precision, p.month_total, t.description
           from public.payments p join public.finance_transactions t on t.payment_id = p.id
          where p.workspace_id = $1 order by p.reference`,
        [world.workspaceId],
      ),
    );
    expect(stored.rows.filter((r) => r.month_total).map((r) => r.reference)).toEqual(['HIST-2026-07-CASH', 'HIST-2026-07-PAYPAL']);
    expect(stored.rows.every((r) => r.date_precision === 'MONTH')).toBe(true);
    expect(stored.rows.find((r) => r.reference === 'HIST-2026-07-CASH')!.description).toContain('total del mes');
    expect(stored.rows.find((r) => r.reference === 'HIST-2026-08-CASH-75')!.description).toContain('día no consta');

    const summary = async (month: string) =>
      asUser(world.ownerId, async (client) => {
        const { rows } = await client.query<{ r: { gross_received_minor: number; received_by_method: Record<string, number> } }>(
          'select public.month_summary($1, $2::date) as r',
          [world.workspaceId, month],
        );
        return rows[0]!.r;
      });

    const july = await summary('2026-07-01');
    expect(july.gross_received_minor).toBe(30000);
    expect(july.received_by_method).toEqual({ PayPal: 15000, Efectivo: 15000 });

    const august = await summary('2026-08-01');
    expect(august.gross_received_minor).toBe(30000);
    expect(august.received_by_method).toEqual({ PayPal: 12500, Efectivo: 17500 });

    // Weeks generated later are untouched, and there is no credit to apply.
    await ensurePeriods(world, '2026-09-20');
    const periods = await listPeriods(world);
    expect(periods.every((p) => p.status === 'PENDING')).toBe(true);
    const coverage = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ r: { credit_minor: number } }>('select public.coverage_summary($1) as r', [world.agreementId]);
      return rows[0]!.r;
    });
    expect(coverage.credit_minor).toBe(0);

    // The money is real in the ledger.
    const balances = await asUser(world.ownerId, (client) =>
      client.query<{ name: string; balance_minor: string }>('select name, balance_minor::text from public.account_balances where workspace_id = $1 order by name', [world.workspaceId]),
    );
    expect(balances.rows.find((r) => r.name === 'PayPal')!.balance_minor).toBe('27500');
    expect(balances.rows.find((r) => r.name === 'Efectivo')!.balance_minor).toBe('32500');
  });

  it('is idempotent by reference and refuses the same reference with different figures or precision', async () => {
    const first = await importPayment(world, 'HIST-2026-07-PAYPAL', 15000, world.methods.paypal, world.accounts.paypal, '2026-07-31T10:00:00Z', 'MONTH', true);
    const again = await importPayment(world, 'HIST-2026-07-PAYPAL', 15000, world.methods.paypal, world.accounts.paypal, '2026-07-31T10:00:00Z', 'MONTH', true);
    expect(again.payment_id).toBe(first.payment_id);
    await expect(
      importPayment(world, 'HIST-2026-07-PAYPAL', 20000, world.methods.paypal, world.accounts.paypal, '2026-07-31T10:00:00Z', 'MONTH', true),
    ).rejects.toThrow(/idempotency_mismatch/);
    await expect(
      importPayment(world, 'HIST-2026-07-PAYPAL', 15000, world.methods.paypal, world.accounts.paypal, '2026-07-31T10:00:00Z', 'DAY'),
    ).rejects.toThrow(/idempotency_mismatch/);
    const count = await asService((client) => client.query('select id from public.payments where workspace_id = $1', [world.workspaceId]));
    expect(count.rows).toHaveLength(1);
  });

  it('only a historical payment carries a month precision or a month total, and both are checked', async () => {
    await expect(
      importPayment(world, 'HIST-2026-07-X', 15000, world.methods.paypal, world.accounts.paypal, '2026-07-31T10:00:00Z', 'DAY', true),
    ).rejects.toThrow(/invalid_precision/);
    await expect(
      importPayment(world, 'HIST-2026-07-Y', 15000, world.methods.paypal, world.accounts.paypal, '2026-07-31T10:00:00Z', 'WEEK' as Precision),
    ).rejects.toThrow(/invalid_precision/);
    // A normal payment can never be marked month-only, not even by hand.
    await ensurePeriods(world, '2026-09-20');
    const normal = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, null) as r',
        [world.agreementId, '2026-09-15T10:00:00Z', world.methods.cash, world.accounts.cash],
      );
      return rows[0]!.r.payment_id;
    });
    await expect(
      asService((client) => client.query(`update public.payments set date_precision = 'MONTH' where id = $1`, [normal])),
    ).rejects.toThrow(/payments_historical_metadata/);
    await expect(
      asUser(world.ownerId, (client) => client.query('select public.set_historical_payment_precision($1, $2, $3)', [normal, 'MONTH', false])),
    ).rejects.toThrow(/not_historical/);
  });

  it('completes the precision of a payment imported before 0041, audited, without touching the money', async () => {
    const { payment_id } = await importPayment(world, 'HIST-2026-07-CASH', 15000, world.methods.cash, world.accounts.cash, '2026-07-31T10:00:00Z');
    const result = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ r: { changed: boolean } }>('select public.set_historical_payment_precision($1, $2, $3) as r', [
        payment_id,
        'MONTH',
        true,
      ]);
      return rows[0]!.r;
    });
    expect(result.changed).toBe(true);
    const row = await asService((client) =>
      client.query<{ date_precision: string; month_total: boolean; amount_minor: string; paid_at: string; description: string }>(
        `select p.date_precision, p.month_total, p.amount_minor::text, p.paid_at::text, t.description
           from public.payments p join public.finance_transactions t on t.payment_id = p.id where p.id = $1`,
        [payment_id],
      ),
    );
    expect(row.rows[0]).toMatchObject({ date_precision: 'MONTH', month_total: true, amount_minor: '15000' });
    expect(row.rows[0]!.description).toContain('total del mes');
    const audit = await asService((client) =>
      client.query<{ data: { before: unknown; after: unknown } }>(
        `select data from public.audit_events where event_type = 'payment.precision_set' and entity_id = $1`,
        [payment_id],
      ),
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.data.before).toEqual({ date_precision: 'DAY', month_total: false });
    // Never the other way round: the anchor day would become "the" day.
    await expect(
      asUser(world.ownerId, (client) => client.query('select public.set_historical_payment_precision($1, $2, $3)', [payment_id, 'DAY', false])),
    ).rejects.toThrow(/precision_cannot_increase/);
    await expect(
      asUser(world.ownerId, (client) => client.query('select public.set_historical_payment_precision($1, $2, $3)', [payment_id, 'MONTH', false])),
    ).rejects.toThrow(/precision_cannot_increase/);
    // The CLIENT projection carries the same flags.
    const history = await asUser(world.clientId, (client) =>
      client.query<{ date_precision: string; month_total: boolean }>('select date_precision, month_total from public.client_payment_history'),
    );
    expect(history.rows).toEqual([{ date_precision: 'MONTH', month_total: true }]);
  });

  it('can never be allocated, reallocated or used as credit, and does not notify the CLIENT', async () => {
    const { payment_id } = await importPayment(world, 'HIST-2026-07-CASH', 15000, world.methods.cash, world.accounts.cash, '2026-07-31T10:00:00Z');
    await ensurePeriods(world, '2026-09-20');
    const periods = await listPeriods(world);
    await expect(
      asUser(world.ownerId, (client) =>
        client.query('select public.reallocate_payment($1, $2::jsonb, null)', [payment_id, JSON.stringify([{ billing_period_id: periods[0]!.billing_period_id, amount_minor: 7500 }])]),
      ),
    ).rejects.toThrow(/historical_payment_allocation/);
    // The OWNER's session cannot insert allocations at all; a privileged path still meets the trigger.
    await expect(
      asUser(world.ownerId, (client) =>
        client.query('insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor) values ($1, $2, $3, 7500)', [
          world.workspaceId,
          payment_id,
          periods[0]!.billing_period_id,
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asServiceAs(world.ownerId, (client) =>
        client.query('insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor) values ($1, $2, $3, 7500)', [
          world.workspaceId,
          payment_id,
          periods[0]!.billing_period_id,
        ]),
      ),
    ).rejects.toThrow(/historical_payment_allocation/);
    const notifications = await asService((client) =>
      client.query('select id from public.notifications where user_id = $1', [world.clientId]),
    );
    expect(notifications.rows).toHaveLength(0);
    const audit = await asService((client) =>
      client.query(`select id from public.audit_events where event_type = 'payment.imported' and entity_id = $1`, [payment_id]),
    );
    expect(audit.rows).toHaveLength(1);
  });

  it('still shows the CLIENT the payment in its history, marked historical', async () => {
    const { payment_id } = await importPayment(world, 'HIST-2026-07-CASH', 15000, world.methods.cash, world.accounts.cash, '2026-07-31T10:00:00Z');
    const history = await asUser(world.clientId, (client) =>
      client.query<{ id: string; historical: boolean; allocated_minor: string }>('select id, historical, allocated_minor::text from public.client_payment_history'),
    );
    expect(history.rows).toEqual([{ id: payment_id, historical: true, allocated_minor: '0' }]);
  });

  it('a month total is a fact about a month, not a payment: no refund, no confirmation, no reallocation, no credit — void only', async () => {
    const { payment_id } = await importPayment(world, 'HIST-2026-07-CASH', 15000, world.methods.cash, world.accounts.cash, '2026-07-31T10:00:00Z', 'MONTH', true);
    await ensurePeriods(world, '2026-09-20');
    const periods = await listPeriods(world);

    await expect(
      asUser(world.ownerId, (client) => client.query('select public.record_refund($1, 2500, now(), null, null)', [payment_id])),
    ).rejects.toThrow(/historical_aggregate/);
    await expect(
      asUser(world.ownerId, (client) => client.query('select public.request_payment_confirmation($1, $2::uuid[], $3, 14)', [payment_id, [], 'x'.repeat(40)])),
    ).rejects.toThrow(/nothing_to_confirm/);
    await expect(
      asUser(world.ownerId, (client) =>
        client.query('select public.reallocate_payment($1, $2::jsonb, null)', [payment_id, JSON.stringify([{ billing_period_id: periods[0]!.billing_period_id, amount_minor: 7500 }])]),
      ),
    ).rejects.toThrow(/historical_payment_allocation/);
    const available = await asUser(world.ownerId, (client) => client.query<{ a: string }>('select app.payment_available($1)::text as a', [payment_id]));
    expect(available.rows[0]!.a).toBe('0');

    // Nothing of it reaches coverage: every week stays pending, paid-through empty.
    const coverage = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ r: { paid_through: string | null; weeks_paid: number; credit_minor: number } }>('select public.coverage_summary($1) as r', [world.agreementId]);
      return rows[0]!.r;
    });
    expect(coverage).toMatchObject({ paid_through: null, weeks_paid: 0, credit_minor: 0 });

    // Voiding the aggregate is how an import mistake is corrected.
    await asUser(world.ownerId, (client) => client.query('select public.void_payment($1, $2, null)', [payment_id, 'Importado con el importe equivocado']));
    const status = await asService((client) => client.query<{ status: string }>('select status::text as status from public.payments where id = $1', [payment_id]));
    expect(status.rows[0]!.status).toBe('VOIDED');
    const july = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ r: { gross_received_minor: number } }>('select public.month_summary($1, $2::date) as r', [world.workspaceId, '2026-07-01']);
      return rows[0]!.r;
    });
    expect(july.gross_received_minor).toBe(0);

    // An individual historical payment (a known amount, day unknown) can still be refunded.
    const august = await importPayment(world, 'HIST-2026-08-CASH-75', 7500, world.methods.cash, world.accounts.cash, '2026-08-31T10:00:00Z', 'MONTH');
    await asUser(world.ownerId, (client) => client.query('select public.record_refund($1, 2500, now(), null, null)', [august.payment_id]));
    const refunded = await asUser(world.ownerId, (client) => client.query<{ r: string }>('select app.payment_refunded($1)::text as r', [august.payment_id]));
    expect(refunded.rows[0]!.r).toBe('2500');
  });
});
