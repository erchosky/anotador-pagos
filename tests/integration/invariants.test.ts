import { beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Whole-database invariants (FINANCE_MODEL §4, DATA_MODEL §Status handling).
 *
 * These run after a mixed sequence of real operations and assert the properties
 * that must hold no matter what order things happened in.
 */
describe('database invariants', () => {
  let world: World;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-07-15');
    const periods = await listPeriods(world);

    await asUser(world.ownerId, async (client) => {
      const openingAccount = await client.query<{ id: string }>(
        'select public.create_account($1, $2, $3::public.account_type, $4::bigint, $5::date) as id',
        [world.workspaceId, 'Caja chica', 'CASH', 15000, '2026-06-01'],
      );
      const cash = openingAccount.rows[0]!.id;

      // A full payment, a partial one, and a multi-week one.
      await client.query(
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, null)',
        [world.agreementId, '2026-06-09T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );
      const multi = await client.query<{ result: { payment_id: string } }>(
        'select public.record_payment($1, 15000, $2::timestamptz, $3, $4, null, null, null, null) as result',
        [world.agreementId, '2026-06-23T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );
      await client.query(
        'select public.record_payment($1, 5000, $2::timestamptz, $3, $4, null, null, null, null)',
        [world.agreementId, '2026-07-07T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );

      // A refund that reverses part of the multi-week payment.
      await client.query('select public.record_refund($1, 7500::bigint, $2::timestamptz, $3, null)', [
        multi.rows[0]!.result.payment_id,
        '2026-07-10T10:00:00Z',
        'Semana no trabajada',
      ]);

      // Personal money moving around.
      await client.query(
        'select public.record_income($1, $2, $3, 18436::bigint, 0::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-06-14', 'Twitch'],
      );
      await client.query(
        'select public.record_expense($1, $2, $3, 2000::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.categories.food, '2026-06-20', 'Compra'],
      );
      await client.query('select public.record_transfer($1, $2, $3, 10000::bigint, $4::date, null, null, null)', [
        world.workspaceId,
        world.accounts.paypal,
        world.accounts.bank,
        '2026-06-25',
      ]);
      await client.query(
        'select public.record_expense($1, $2, $3, 2500::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.bank, world.categories.tech, '2026-06-28', 'Cable'],
      );
      await client.query('select public.reconcile_account($1, 12500::bigint, $2::date, $3, null)', [
        cash,
        '2026-06-30',
        'Diferencia de caja',
      ]);

      // A week explicitly overpaid by hand.
      await client.query(
        `select public.record_payment($1, 9000, $2::timestamptz, $3, $4, null, null, $5::jsonb, null)`,
        [
          world.agreementId,
          '2026-07-14T10:00:00Z',
          world.methods.paypal,
          world.accounts.paypal,
          JSON.stringify([{ billing_period_id: periods.at(-1)!.billing_period_id, amount_minor: 9000 }]),
        ],
      );
    });
  });

  it('keeps the cached period status equal to the derived status', async () => {
    const mismatches = await asService((client) =>
      client.query(
        `select bp.id from public.billing_periods bp
         where bp.status is distinct from
               app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at)`,
      ),
    );
    expect(mismatches.rows).toEqual([]);
  });

  it('never allocates a payment beyond its own amount (F-1)', async () => {
    const broken = await asService((client) =>
      client.query('select id from public.payments p where app.payment_allocated(p.id) > p.amount_minor'),
    );
    expect(broken.rows).toEqual([]);
  });

  it('never refunds more than the original payment (F-2)', async () => {
    const broken = await asService((client) =>
      client.query(
        `select id from public.payments p
         where p.kind = 'PAYMENT' and app.payment_refunded(p.id) > p.amount_minor`,
      ),
    );
    expect(broken.rows).toEqual([]);
  });

  it('balances every account against its remaining funding lots (F-9)', async () => {
    const broken = await asService((client) =>
      client.query(
        `select a.id, b.balance, l.lots from public.accounts a
         join lateral (
           select coalesce(sum(e.amount_minor), 0) as balance
           from public.finance_entries e
           join public.finance_transactions t on t.id = e.transaction_id
           where e.account_id = a.id and t.status = 'ACTIVE'
         ) b on true
         join lateral (
           select coalesce(sum(fl.amount_minor - app.lot_consumed(fl.id)), 0) as lots
           from public.funding_lots fl
           where fl.account_id = a.id and fl.status = 'ACTIVE'
         ) l on true
         where b.balance <> l.lots`,
      ),
    );
    expect(broken.rows).toEqual([]);
  });

  it('funds every outflow completely and over-consumes no lot (F-6, F-7)', async () => {
    const unfunded = await asService((client) =>
      client.query(
        `select e.id from public.finance_entries e
         join public.finance_transactions t on t.id = e.transaction_id
         where e.amount_minor < 0 and t.status = 'ACTIVE'
           and app.entry_funded(e.id) <> -e.amount_minor`,
      ),
    );
    const overspent = await asService((client) =>
      client.query('select id from public.funding_lots l where app.lot_consumed(l.id) > l.amount_minor'),
    );

    expect(unfunded.rows).toEqual([]);
    expect(overspent.rows).toEqual([]);
  });

  it('assigns every period to exactly one month: the one it starts in (0053)', async () => {
    const broken = await asService((client) =>
      client.query(
        `select id from public.billing_periods
         where month_key <> date_trunc('month', starts_on::timestamp)::date`,
      ),
    );
    expect(broken.rows).toEqual([]);
  });

  it('keeps at most one live publication per report (ADR-010)', async () => {
    const broken = await asService((client) =>
      client.query(
        `select report_id from public.weekly_report_versions
         where status = 'PUBLISHED' group by report_id having count(*) > 1`,
      ),
    );
    expect(broken.rows).toEqual([]);
  });

  it('leaves no table without RLS or without a policy', async () => {
    const noRls = await asService((client) => client.query('select * from app.tables_without_rls()'));
    const noPolicies = await asService((client) => client.query('select * from app.tables_without_policies()'));
    expect(noRls.rows).toEqual([]);
    expect(noPolicies.rows).toEqual([]);
  });
});
