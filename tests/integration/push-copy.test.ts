import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * What the phone actually says (0064): the notification row, what `send.ts`
 * gathers around it — the reader's role, the CLIENT's name, the installment's
 * amount — and the copy built from all of it. The copy itself is unit-tested;
 * this proves the joins find what the copy needs.
 */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

const { loadPushContext } = await import('../../src/modules/push/send');
const { buildPushPayload } = await import('../../src/modules/push/payload');

let world: World;

async function copyOf(type: string, userId: string): Promise<string> {
  const id = await asService(async (c) => {
    const { rows } = await c.query<{ id: string }>(
      'select id from public.notifications where type = $1::public.notification_type and user_id = $2 order by created_at desc limit 1',
      [type, userId],
    );
    return rows[0]!.id;
  });
  const context = await loadPushContext({ id });
  const payload = buildPushPayload(context!);
  return `${payload.title} · ${payload.body}`.replace(/ /g, ' ');
}

async function firstPeriod(): Promise<{ id: string; due: number }> {
  return asUser(world.ownerId, async (c) => {
    const { rows } = await c.query<{ id: string; amount_due_minor: string }>(
      'select id, amount_due_minor from public.billing_periods where workspace_id = $1 order by starts_on limit 1',
      [world.workspaceId],
    );
    return { id: rows[0]!.id, due: Number(rows[0]!.amount_due_minor) };
  });
}

beforeEach(async () => {
  world = await setupWorld({ startsOn: '2026-06-01', withClient: true });
  await ensurePeriods(world, '2026-06-24');
  await asService((c) => c.query('delete from public.notifications'));
  await asService((c) => c.query("update public.profiles set display_name = 'Ana' where id = $1", [world.clientId]));
});

describe('push copy from real notifications', () => {
  it('the payment day reads right on each side', async () => {
    const period = await firstPeriod();
    // The first installment ended yesterday: today is its payment day.
    await asService(async (c) => {
      await c.query('alter table public.billing_periods disable trigger billing_periods_on_grid');
      try {
        await c.query('update public.billing_periods set starts_on = current_date - 7, ends_on = current_date - 1 where id = $1', [period.id]);
      } finally {
        await c.query('alter table public.billing_periods enable trigger billing_periods_on_grid');
      }
    });
    await asService((c) => c.query('select public.run_notification_jobs()'));

    expect(await copyOf('PAYMENT_DAY', world.clientId)).toBe('¡Hoy es día de pago! 😃 · Te tocan 75 €. Entra para ver la cuota.');
    expect(await copyOf('PAYMENT_DAY', world.ownerId)).toBe('¡Hoy es día de pago! 😃 · Ana tiene que pagarte 75 € hoy.');
  });

  it('a newly published installment carries its amount, and a signed-for notice the CLIENT’s name', async () => {
    const period = await firstPeriod();
    const noticeDay = await asService(async (c) => (await c.query<{ d: string }>("select ((now() at time zone 'Europe/Madrid')::date - 3)::text as d")).rows[0]!.d);
    const shortDay = (iso: string) => `${Number(iso.slice(8))} ${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'][Number(iso.slice(5, 7)) - 1]}`;
    await asUser(world.ownerId, async (c) => {
      const report = await c.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [period.id]);
      await c.query(`select public.save_weekly_report_draft($1, 1, 'Cuota', $2::jsonb)`, [
        report.rows[0]!.id,
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'Hecho' } }]),
      ]);
      await c.query('select public.publish_weekly_report($1, null, null)', [report.rows[0]!.id]);
    });
    expect(await copyOf('WEEK_PUBLISHED', world.clientId)).toBe(
      'Ya tienes tu cuota nueva · Del 1 al 7 jun: 75 €. Entra para ver el trabajo hecho.',
    );

    await asUser(world.clientId, (c) =>
      // A notice only accepts recent days, so the date moves with the calendar.
      c.query('select public.submit_payment_notice(7500, $2::date, $1, null, null)', [world.methods.paypal, noticeDay]),
    );
    expect(await copyOf('PAYMENT_NOTICE_SUBMITTED', world.ownerId)).toBe(`Ana dice que te ha pagado · 75 € el ${shortDay(noticeDay)}. Revísalo y apúntalo.`);
  });
});
