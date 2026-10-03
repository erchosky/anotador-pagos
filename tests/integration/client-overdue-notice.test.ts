import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * The notice the CLIENT gets when an installment is overdue — since 0064, from
 * the day after the payment day (the payment day has its own notice, below).
 *
 * The rule the product asked for is "once per installment, ever" — not a
 * reminder that nags. In a job that a scheduler may run twice, or twice at
 * once, "once" is a claim about the database and not about the code, so these
 * tests run the job again and again and count rows.
 *
 * The dates are forced rather than waited for: an installment only ends on the
 * 7th, 14th, 21st or the last of a month, so a test that depended on today's
 * date would pass four days a month. The grid trigger is lifted exactly as
 * `confirmation-lifecycle` lifts the snapshot trigger, and put back.
 */

let world: World;

/** Moves an installment so it ended `days` ago, past the grid the app enforces. */
async function endedDaysAgo(periodId: string, days: number): Promise<void> {
  await asService(async (client) => {
    await client.query('alter table public.billing_periods disable trigger billing_periods_on_grid');
    try {
      await client.query(
        `update public.billing_periods
            set starts_on = (current_date - $2::int - 6),
                ends_on = (current_date - $2::int)
          where id = $1`,
        [periodId, days],
      );
    } finally {
      await client.query('alter table public.billing_periods enable trigger billing_periods_on_grid');
    }
  });
}

async function runJobs(): Promise<number> {
  return asService(async (client) => {
    const { rows } = await client.query<{ n: number }>('select public.run_notification_jobs() as n');
    return Number(rows[0]!.n);
  });
}

async function noticesForClient(): Promise<Array<Record<string, unknown>>> {
  return asService(async (client) => {
    const { rows } = await client.query(
      `select entity_id, deep_link, dedupe_key, payload
         from public.notifications
        where type = 'INSTALLMENT_OVERDUE' and user_id = $1`,
      [world.clientId],
    );
    return rows as Array<Record<string, unknown>>;
  });
}

/** The oldest installment of the world, which nothing has paid. */
async function firstPeriod(): Promise<{ id: string; due: number }> {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ id: string; amount_due_minor: string }>(
      'select id, amount_due_minor from public.billing_periods where workspace_id = $1 order by starts_on limit 1',
      [world.workspaceId],
    );
    return { id: rows[0]!.id, due: Number(rows[0]!.amount_due_minor) };
  });
}

beforeEach(async () => {
  world = await setupWorld({ startsOn: '2026-06-01', withClient: true });
  await ensurePeriods(world, '2026-06-24');
  // Nothing from the owner's own reminders should be mistaken for the client's.
  await asService((client) => client.query('delete from public.notifications'));
});

describe('the CLIENT is told once when an installment is overdue', () => {
  it('writes exactly one notice, naming the installment and what is owed', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 2);

    await runJobs();

    const notices = await noticesForClient();
    expect(notices).toHaveLength(1);
    expect(notices[0]!['entity_id']).toBe(period.id);
    expect(notices[0]!['deep_link']).toMatch(/^\/cliente\//);
    expect(Number((notices[0]!['payload'] as Record<string, unknown>)['outstanding_minor'])).toBe(period.due);
  });

  it('does not repeat, however many times the scheduler runs', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 2);

    await runJobs();
    await runJobs();
    await runJobs();
    await runJobs();

    expect(await noticesForClient()).toHaveLength(1);
  });

  it('does not repeat even after the notice has been read', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 2);
    await runJobs();
    await asService((client) => client.query('update public.notifications set read_at = now()'));

    await runJobs();

    // The dedupe key has no date in it: the notice is once per installment, for good.
    expect(await noticesForClient()).toHaveLength(1);
  });

  it('points at a page that exists: the coverage screen while the work is unpublished', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 2);

    await runJobs();

    // The CLIENT's page for an installment exists only once it is published.
    // A notification that lands on «esta página no existe» is worse than none.
    const [notice] = await noticesForClient();
    expect(notice!['deep_link']).toMatch(/^\/cliente\/calendario\?mes=\d{4}-\d{2}$/);
  });

  it('points at the installment itself once the work is published', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 2);
    await asUser(world.ownerId, async (client) => {
      const report = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [period.id]);
      const reportId = report.rows[0]!.id;
      await client.query(`select public.save_weekly_report_draft($1, 1, 'Cuota', $2::jsonb)`, [
        reportId,
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'Hecho' } }]),
      ]);
      await client.query('select public.publish_weekly_report($1, null, null)', [reportId]);
    });

    await runJobs();

    const [notice] = await noticesForClient();
    expect(notice!['deep_link']).toBe(`/cliente/semanas/${period.id}`);
  });

  it('says nothing about an installment that is already covered', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 2);
    await asUser(world.ownerId, (client) =>
      client.query('select public.record_payment($1, $2, now(), $3, $4, null, null, $5::jsonb, null)', [
        world.agreementId,
        period.due,
        world.methods.cash,
        world.accounts.cash,
        JSON.stringify([{ billing_period_id: period.id, amount_minor: period.due }]),
      ]),
    );

    await runJobs();

    expect(await noticesForClient()).toHaveLength(0);
  });

  it('says nothing about a history of old debts, only about what has just fallen due', async () => {
    const period = await firstPeriod();
    // Older than the window: real, still owed, and not news.
    await endedDaysAgo(period.id, 60);

    await runJobs();

    expect(await noticesForClient()).toHaveLength(0);
  });
});

async function noticesOf(type: string): Promise<Array<{ user_id: string; entity_id: string; payload: Record<string, unknown> }>> {
  return asService(async (client) => {
    const { rows } = await client.query<{ user_id: string; entity_id: string; payload: Record<string, unknown> }>(
      'select user_id, entity_id, payload from public.notifications where type = $1::public.notification_type order by created_at',
      [type],
    );
    return rows;
  });
}

async function submitNotice(): Promise<void> {
  await asUser(world.clientId, (client) =>
    client.query('select public.submit_payment_notice(7500, current_date, $1, null, null)', [world.methods.paypal]),
  );
}

describe('the payment day (0064)', () => {
  it('tells both sides on the day after the last of the installment, once, with what is owed', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 1);

    await runJobs();
    await runJobs();

    const day = await noticesOf('PAYMENT_DAY');
    expect(day.map((n) => n.user_id).sort()).toEqual([world.clientId, world.ownerId].sort());
    expect(day.every((n) => n.entity_id === period.id && Number(n.payload['outstanding_minor']) === period.due)).toBe(true);
    // The OWNER's copy names the CLIENT.
    expect(day.find((n) => n.user_id === world.ownerId)!.payload['client_user_id']).toBe(world.clientId);
    // It is not overdue yet, on either side (the world's June installments are, for the OWNER).
    expect(await noticesForClient()).toHaveLength(0);
    expect((await noticesOf('PAYMENT_OVERDUE')).map((n) => n.entity_id)).not.toContain(period.id);
  });

  it('says nothing on the payment day of an installment already covered', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 1);
    await asUser(world.ownerId, (client) =>
      client.query('select public.record_payment($1, $2, now(), $3, $4, null, null, $5::jsonb, null)', [
        world.agreementId,
        period.due,
        world.methods.cash,
        world.accounts.cash,
        JSON.stringify([{ billing_period_id: period.id, amount_minor: period.due }]),
      ]),
    );

    await runJobs();

    expect(await noticesOf('PAYMENT_DAY')).toHaveLength(0);
  });

  it('is not sent while a «ya te he pagado» waits for the OWNER', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 1);
    await submitNotice();

    await runJobs();

    expect(await noticesOf('PAYMENT_DAY')).toHaveLength(0);
  });

  it('nor is anything overdue, to either side, while that notice waits', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 3);
    await submitNotice();

    await runJobs();

    expect(await noticesForClient()).toHaveLength(0);
    expect(await noticesOf('PAYMENT_OVERDUE')).toHaveLength(0);
  });
});

describe('the OWNER is told an installment is still unpaid (0064)', () => {
  it('from the day after the payment day, pushing only the first reminder of each installment', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 2);

    await runJobs();
    // A week later the inbox gets its weekly row; the phone does not.
    await asService((client) => client.query("select public.run_notification_jobs(current_date + 7)"));

    const overdue = (await noticesOf('PAYMENT_OVERDUE')).filter((n) => n.entity_id === period.id);
    expect(overdue.map((n) => n.payload['first'])).toEqual([true, false]);
    expect(overdue[0]!.payload['client_user_id']).toBe(world.clientId);
  });
});

describe('the push that follows the notice', () => {
  it('hands each notice out exactly once, however often the route runs', async () => {
    const period = await firstPeriod();
    await endedDaysAgo(period.id, 2);
    await runJobs();

    const claim = async (): Promise<number> =>
      asService(async (client) => {
        const { rows } = await client.query(
          `select * from public.claim_notifications_to_push(array['INSTALLMENT_OVERDUE'])`,
        );
        return rows.length;
      });

    expect(await claim()).toBe(1);
    expect(await claim()).toBe(0);
    expect(await claim()).toBe(0);
  });

  it('is not callable by a session', async () => {
    const reachable = await asService(async (client) => {
      const { rows } = await client.query<{ anon: boolean; authenticated: boolean }>(
        `select has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as authenticated
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = 'claim_notifications_to_push'`,
      );
      return rows[0]!;
    });

    expect(reachable.anon).toBe(false);
    expect(reachable.authenticated).toBe(false);
  });
});
