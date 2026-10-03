import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/** Week generation and agreement rules (mission §13.8–§13.12, §13.18, §11.5). */
describe('billing rules', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
  });

  it('§13.8 a voided installment is never generated again (0059)', async () => {
    // The weekly-era rule regenerated a voided week, so a void made on Monday
    // was undone by that night's scheduler, or at once by the home screen's
    // self-healing when the voided one was the current installment. A void is
    // the OWNER's decision, and it sticks.
    const periods = await listPeriods(world);
    const target = periods[1]!;

    await asUser(world.ownerId, (c) =>
      c.query('select public.void_billing_period($1, $2)', [target.billing_period_id, 'Cuota creada por error']),
    );

    const created = await ensurePeriods(world, '2026-06-24');
    expect(created).toBe(0);

    const again = (await listPeriods(world)).filter((p) => p.starts_on === target.starts_on);
    expect(again.map((p) => p.status)).toEqual(['VOID']);
  });

  it('§13.9 a new rate placed before a scheduled one ends where the scheduled one starts', async () => {
    await asUser(world.ownerId, async (c) => {
      await c.query('select public.set_agreement_rate($1, 10000, $2::date, $3::date)', [world.agreementId, '2026-08-01', '2026-06-24']);
      await c.query('select public.set_agreement_rate($1, 9000, $2::date, $3::date)', [world.agreementId, '2026-07-01', '2026-06-24']);
    });
    const rates = await asService((c) =>
      c.query<{ amount_minor: string; effective_from: string; effective_until: string | null }>(
        `select amount_minor::text, effective_from::text, effective_until::text
         from public.agreement_rates where agreement_id = $1 order by effective_from`,
        [world.agreementId],
      ),
    );
    expect(rates.rows).toEqual([
      { amount_minor: '30000', effective_from: '2026-06-01', effective_until: '2026-07-01' },
      { amount_minor: '9000', effective_from: '2026-07-01', effective_until: '2026-08-01' },
      { amount_minor: '10000', effective_from: '2026-08-01', effective_until: null },
    ]);
  });

  it('§13.10 a workspace set up without a date starts its agreement on the first of the current month (0054)', async () => {
    const result = await asService(async (c) => {
      await c.query('truncate public.memberships, public.agreements, public.agreement_rates, public.billing_periods restart identity cascade');
      const { rows } = await c.query<{ today: string }>(`select (now() at time zone 'Europe/Madrid')::date::text as today`);
      const owner = await c.query<{ id: string }>(`insert into auth.users (id, email) values (gen_random_uuid(), 'o2@example.test') returning id`);
      const setup = await c.query<{ r: { starts_on: string } }>(
        `select public.setup_workspace($1, 'Owner', 'W', 'A', null, 7500, 'Europe/Madrid') as r`,
        [owner.rows[0]!.id],
      );
      return { ...rows[0]!, startsOn: setup.rows[0]!.r.starts_on };
    });
    expect(result.startsOn).toBe(`${result.today.slice(0, 7)}-01`);
  });

  it('§13.11 a PAUSED agreement generates no weeks, with or without a pause row', async () => {
    await asService((c) => c.query(`update public.agreements set status = 'PAUSED' where id = $1`, [world.agreementId]));
    const created = await ensurePeriods(world, '2026-07-31');
    expect(created).toBe(0);

    await asService((c) => c.query(`update public.agreements set status = 'ACTIVE' where id = $1`, [world.agreementId]));
    expect(await ensurePeriods(world, '2026-07-31')).toBeGreaterThan(0);
  });

  it('§13.12 every ended installment still owing is overdue for the OWNER, published or not (0059)', async () => {
    // It used to take a published report; the CLIENT was told about the same
    // installments without one (0058), so the two sides disagreed.
    const periods = await listPeriods(world);
    await asUser(world.ownerId, async (c) => {
      const report = await c.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [periods[0]!.billing_period_id]);
      await c.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.id,
        'Semana',
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'hecho' } }]),
      ]);
      await c.query('select public.publish_weekly_report($1, null, null)', [report.rows[0]!.id]);
    });

    await asService((c) => c.query('select public.run_notification_jobs()'));

    const overdue = await asService((c) =>
      c.query<{ entity_id: string }>(`select entity_id from public.notifications where type = 'PAYMENT_OVERDUE'`),
    );
    expect(overdue.rows.map((r) => r.entity_id).sort()).toEqual(periods.map((p) => p.billing_period_id).sort());

    const reminders = await asService((c) =>
      c.query<{ entity_id: string }>(`select entity_id from public.notifications where type = 'WEEK_UNPUBLISHED_REMINDER'`),
    );
    expect(reminders.rows.map((r) => r.entity_id)).not.toContain(periods[0]!.billing_period_id);
    expect(reminders.rows.length).toBeGreaterThan(0);
  });

  it('§13.18 no "puedes cerrar el mes" for a month already closed', async () => {
    // Close the previous month, then run the jobs: nothing about it should land.
    const previous = await asService(async (c) => {
      const { rows } = await c.query<{ m: string }>(
        `select (date_trunc('month', (now() at time zone 'Europe/Madrid')::date::timestamp) - interval '1 month')::date::text as m`,
      );
      return rows[0]!.m;
    });
    await asUser(world.ownerId, (c) => c.query('select public.close_month($1, $2::date, null)', [world.workspaceId, previous]));
    await asService((c) => c.query('select public.run_notification_jobs()'));
    const ready = await asService((c) =>
      c.query(`select id from public.notifications where type = 'MONTH_CLOSE_READY'`),
    );
    expect(ready.rows).toHaveLength(0);
  });

  // §11.5 (an invitation binds exactly the agreement it names) left with the
  // invitation backend: OUT OF V1, removed by 0052.
});
