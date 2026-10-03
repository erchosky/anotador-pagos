import { beforeAll, describe, expect, it } from 'vitest';
import { asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * What the CLIENT actually sees. Every assertion goes through the `client_*`
 * projection, which is the same surface the CLIENT screens read.
 */
describe('client experience', () => {
  let world: World;
  let publishedPeriodId: string;
  let draftPeriodId: string;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
    const periods = await listPeriods(world);
    publishedPeriodId = periods[0]!.billing_period_id as string;
    draftPeriodId = periods[1]!.billing_period_id as string;

    await asUser(world.ownerId, async (client) => {
      // One published week…
      const report = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [
        publishedPeriodId,
      ]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.id,
        'Primera semana',
        JSON.stringify([
          { type: 'HEADING', content: { text: 'Qué hice' } },
          { type: 'PARAGRAPH', content: { text: 'Fotos y fichas de producto.' } },
        ]),
      ]);
      await client.query('select public.publish_weekly_report($1, null, null)', [report.rows[0]!.id]);

      // …and one that stays a draft.
      const draft = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [
        draftPeriodId,
      ]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        draft.rows[0]!.id,
        'Borrador',
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'Todavía escribiendo.' } }]),
      ]);

      await client.query(
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, $5, $6, null, null)',
        [
          world.agreementId,
          '2026-06-09T10:00:00Z',
          world.methods.paypal,
          world.accounts.paypal,
          'REF-PRIVADA',
          'Nota privada del owner',
        ],
      );

      // Private money the CLIENT must never see anywhere.
      await client.query(
        'select public.record_income($1, $2, $3, 18436::bigint, 0::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.sources.twitch, '2026-06-14', 'Twitch'],
      );
      await client.query(
        'select public.record_expense($1, $2, $3, 2000::bigint, $4::date, $5, null, null, null)',
        [world.workspaceId, world.accounts.paypal, world.categories.food, '2026-06-20', 'Compra'],
      );
    });
  });

  it('lists only published weeks, never drafts', async () => {
    const weeks = await asUser(world.clientId, (client) =>
      client.query<{ id: string; title: string }>(
        `select p.id, v.title from public.client_billing_periods p
         join public.client_weekly_publications v on v.billing_period_id = p.id
         order by p.starts_on`,
      ),
    );

    expect(weeks.rows).toHaveLength(1);
    expect(weeks.rows[0]).toMatchObject({ id: publishedPeriodId, title: 'Primera semana' });
  });

  it('reads the frozen publication content, not the draft', async () => {
    const blocks = await asUser(world.clientId, (client) =>
      client.query<{ type: string; content: { text: string } }>(
        `select b.type::text as type, b.content
         from public.client_publication_blocks b
         join public.client_weekly_publications v on v.version_id = b.version_id
         order by b.position`,
      ),
    );

    expect(blocks.rows.map((row) => row.content.text)).toEqual(['Qué hice', 'Fotos y fichas de producto.']);
  });

  it('shows the money of the agreement and nothing else', async () => {
    const week = await asUser(world.clientId, (client) =>
      client.query<{ amount_due_minor: string; paid_minor: string; outstanding_minor: string }>(
        'select amount_due_minor, paid_minor, outstanding_minor from public.client_billing_periods where id = $1',
        [publishedPeriodId],
      ),
    );

    expect(week.rows[0]).toEqual({ amount_due_minor: '7500', paid_minor: '7500', outstanding_minor: '0' });
  });

  it('summarises each month without exposing anything private', async () => {
    const months = await asUser(world.clientId, (client) =>
      client.query<{ generated_minor: string; paid_minor: string; week_count: string }>(
        'select generated_minor, paid_minor, week_count from public.client_monthly_summary',
      ),
    );

    // Every started week counts for the CLIENT, report or no report (0047):
    // the published one is paid, the drafts are owed. Nothing private in the row.
    expect(months.rows).toHaveLength(1);
    expect(months.rows[0]).toEqual({ generated_minor: '30000', paid_minor: '7500', week_count: '4' });
  });

  it('shows payment history with no private field in it', async () => {
    const payments = await asUser(world.clientId, (client) =>
      client.query('select * from public.client_payments'),
    );

    expect(payments.rows).toHaveLength(1);
    const [payment] = payments.rows as Array<Record<string, unknown>>;
    expect(payment).toMatchObject({ amount_minor: '7500', payment_method: 'PayPal' });
    expect(Object.keys(payment!)).not.toContain('reference');
    expect(Object.keys(payment!)).not.toContain('notes');
    expect(Object.keys(payment!)).not.toContain('destination_account_id');
  });

  it('cannot reach the private ledger from any client view', async () => {
    await asUser(world.clientId, async (client) => {
      for (const view of ['client_billing_periods', 'client_weekly_publications', 'client_payments']) {
        const columns = await client.query<{ column_name: string }>(
          'select column_name from information_schema.columns where table_name = $1',
          [view],
        );
        const names = columns.rows.map((row) => row.column_name);
        expect(names).not.toContain('notes');
        expect(names).not.toContain('destination_account_id');
      }
    });
  });

  it('gives the OWNER preview exactly the same rows as the CLIENT (ADR-008)', async () => {
    const projection = `
      select p.id, p.amount_due_minor, p.paid_minor, p.outstanding_minor, p.status::text as status,
             v.version_id, v.title
      from public.client_billing_periods p
      join public.client_weekly_publications v on v.billing_period_id = p.id
      order by p.starts_on`;

    const asOwner = await asUser(world.ownerId, (client) => client.query(projection));
    const asClient = await asUser(world.clientId, (client) => client.query(projection));

    expect(asOwner.rows).toEqual(asClient.rows);
  });

  it('stops seeing a week once its publication is withdrawn', async () => {
    const version = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `select v.id from public.weekly_report_versions v
         join public.weekly_reports wr on wr.id = v.report_id
         where wr.billing_period_id = $1 and v.status = 'PUBLISHED'`,
        [publishedPeriodId],
      );
      return rows[0]!.id;
    });

    await asUser(world.ownerId, (client) =>
      client.query('select public.withdraw_publication($1, $2)', [version, 'Datos incorrectos']),
    );

    const weeks = await asUser(world.clientId, (client) =>
      client.query('select * from public.client_weekly_publications'),
    );
    expect(weeks.rows).toHaveLength(0);

    // The record itself survives for the OWNER (BR-135).
    const stored = await asUser(world.ownerId, (client) =>
      client.query<{ status: string }>('select status::text as status from public.weekly_report_versions where id = $1', [
        version,
      ]),
    );
    expect(stored.rows[0]!.status).toBe('WITHDRAWN');
  });
});
