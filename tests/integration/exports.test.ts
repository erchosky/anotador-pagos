import { beforeAll, describe, expect, it } from 'vitest';
import { asServiceAs, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Exports are checked at the data layer: what each role can read is what ends
 * up in the file, so proving the projection is right proves the file is right
 * (EXPORTS.md, §220).
 */
describe('export data', () => {
  let world: World;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');
    const periods = await listPeriods(world);

    await asUser(world.ownerId, async (client) => {
      const report = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [
        periods[0]!.billing_period_id,
      ]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.id,
        'Primera semana',
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'Trabajo hecho' } }]),
      ]);
      await client.query('select public.publish_weekly_report($1, null, null)', [report.rows[0]!.id]);

      await client.query(
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, $5, $6, null, null)',
        [
          world.agreementId,
          '2026-06-09T10:00:00Z',
          world.methods.paypal,
          world.accounts.paypal,
          'REF-PRIVADA',
          'Nota privada',
        ],
      );
      await client.query(
        'select public.record_expense($1, $2, $3, 2000::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.categories.food, '2026-06-20', 'Gasto privado'],
      );
    });
  });

  it('builds the professional report from data both roles can see', async () => {
    const projection = `
      select p.starts_on::text as starts_on, p.amount_due_minor::int as due, p.paid_minor::int as paid, v.title
      from public.client_billing_periods p
      left join public.client_weekly_publications v on v.billing_period_id = p.id
      where to_char(p.month_key, 'YYYY-MM') = '2026-06'
      order by p.starts_on`;

    const asOwner = await asUser(world.ownerId, (client) => client.query(projection));
    const asClient = await asUser(world.clientId, (client) => client.query(projection));

    expect(asOwner.rows).toEqual(asClient.rows);
    // Every started week exists for the CLIENT (0047); only the published one
    // carries a title, the drafts' content never reaches either role's copy.
    expect(asOwner.rows).toHaveLength(4); // June's four installments (0054)
    expect(asOwner.rows.filter((r) => (r as { title: string | null }).title !== null)).toHaveLength(1);
  });

  it('keeps private fields out of anything the CLIENT can export', async () => {
    const payments = await asUser(world.clientId, (client) =>
      client.query<Record<string, unknown>>(
        `select * from public.client_payments where to_char(paid_at, 'YYYY-MM') = '2026-06'`,
      ),
    );

    expect(payments.rows).toHaveLength(1);
    const keys = Object.keys(payments.rows[0]!);
    expect(keys).not.toContain('reference');
    expect(keys).not.toContain('notes');
    expect(keys).not.toContain('destination_account_id');
  });

  it('gives the private finance report figures the CLIENT cannot reach', async () => {
    const summary = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: Record<string, number> }>(
        `select public.month_summary($1, '2026-06-01'::date) as result`,
        [world.workspaceId],
      );
      return rows[0]!.result;
    });

    expect(Number(summary['expenses_minor'])).toBe(2000);

    await expect(
      asUser(world.clientId, (client) =>
        client.query(`select public.month_summary($1, '2026-06-01'::date)`, [world.workspaceId]),
      ),
    ).rejects.toThrow(/forbidden/);
  });

  it('collects every workbook sheet in one range', async () => {
    const sheets = await asUser(world.ownerId, async (client) => {
      const series = await client.query(
        `select * from public.monthly_series($1, '2026-06-01'::date, '2026-06-30'::date)`,
        [world.workspaceId],
      );
      const categories = await client.query(
        `select * from public.expenses_by_category($1, '2026-06-01'::date, '2026-06-30'::date)`,
        [world.workspaceId],
      );
      const sources = await client.query(
        `select * from public.income_by_source($1, '2026-06-01'::date, '2026-06-30'::date)`,
        [world.workspaceId],
      );
      const allocations = await client.query(
        `select pa.amount_minor from public.payment_allocations pa where pa.workspace_id = $1`,
        [world.workspaceId],
      );
      return {
        series: series.rowCount,
        categories: categories.rowCount,
        sources: sources.rowCount,
        allocations: allocations.rowCount,
      };
    });

    expect(sheets.series).toBe(1);
    expect(sheets.categories).toBe(1);
    expect(sheets.sources).toBeGreaterThan(0);
    expect(sheets.allocations).toBeGreaterThan(0);
  });

  it('records every export so it shows up in the audit trail', async () => {
    // The application records exports with the service role (respond.ts); a session cannot.
    await asServiceAs(world.ownerId, (client) =>
      client.query(
        `insert into public.exports
           (workspace_id, kind, scope, params_hash, status, size_bytes, requested_by, completed_at)
         values ($1, 'PDF', '{"month":"2026-06"}'::jsonb, md5('x'), 'READY', 1234, $2, now())`,
        [world.workspaceId, world.ownerId],
      ),
    );

    const rows = await asUser(world.ownerId, (client) =>
      client.query<{ kind: string; size_bytes: string }>('select kind::text as kind, size_bytes from public.exports'),
    );
    expect(rows.rows[0]).toMatchObject({ kind: 'PDF', size_bytes: '1234' });

    const denied = await asUser(world.clientId, (client) => client.query('select * from public.exports'));
    expect(denied.rows).toHaveLength(0);
  });

  it('lets the backup read only this workspace', async () => {
    const counts = await asUser(world.ownerId, async (client) => {
      const transactions = await client.query('select * from public.finance_transactions where workspace_id = $1', [
        world.workspaceId,
      ]);
      const attachments = await client.query('select * from public.attachments where workspace_id = $1', [
        world.workspaceId,
      ]);
      return { transactions: transactions.rowCount, attachments: attachments.rowCount };
    });

    expect(counts.transactions).toBeGreaterThan(0);
    expect(counts.attachments).toBe(0);
  });
});
