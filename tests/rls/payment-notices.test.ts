import { beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, expectDenied } from '../helpers/db';
import { createUser, ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * Who may see and close a «ya te he pagado» (0060).
 *
 * The CLIENT writes it through the function and both sides read it; nobody
 * else sees it, and no session writes the rows by hand.
 */
describe('payment notice permissions', () => {
  let world: World;
  let noticeId: string;
  let outsiderId: string;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
    noticeId = await asUser(world.clientId, async (client) => {
      const { rows } = await client.query<{ r: { notice_id: string } }>(
        "select public.submit_payment_notice(7500, current_date, $1, 'Bizum', null) as r",
        [world.methods.paypal],
      );
      return rows[0]!.r.notice_id;
    });
    outsiderId = await asService((client) => createUser(client, 'fuera-avisos@example.test'));
  });

  it('both sides read it; a stranger and anon read nothing', async () => {
    for (const userId of [world.ownerId, world.clientId]) {
      const { rows } = await asUser(userId, (client) => client.query('select id from public.payment_notices'));
      expect(rows).toHaveLength(1);
    }
    const stranger = await asUser(outsiderId, (client) => client.query('select id from public.payment_notices'));
    expect(stranger.rows).toEqual([]);
    await expect(asAnon((client) => client.query('select id from public.payment_notices'))).rejects.toThrow();
  });

  it('no session writes the rows directly', async () => {
    for (const userId of [world.ownerId, world.clientId]) {
      await expectDenied(() =>
        asUser(userId, (client) => client.query('update public.payment_notices set amount_minor = 1 where id = $1', [noticeId])),
      );
      await expectDenied(() => asUser(userId, (client) => client.query('delete from public.payment_notices where id = $1', [noticeId])));
    }
  });

  it('a stranger cannot close it, and the CLIENT cannot either', async () => {
    for (const userId of [outsiderId, world.clientId]) {
      await expect(
        asUser(userId, (client) => client.query("select public.dismiss_payment_notice($1, 'no')", [noticeId])),
      ).rejects.toThrow();
    }
    await expect(
      asUser(outsiderId, (client) => client.query("select public.submit_payment_notice(100, current_date, null, null, null)")),
    ).rejects.toThrow();
  });
});
