import { beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, expectDenied } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { createUser, ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * Who may see, sign, withdraw and annul days not charged (0059).
 *
 * The OWNER writes the ticket and the CLIENT it names signs it; both read it,
 * nobody else sees it, and no session writes the rows by hand.
 */
describe('day cancellation permissions', () => {
  let world: World;
  let cancellationId: string;
  let outsiderId: string;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');

    cancellationId = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ r: { cancellation_id: string } }>(
        "select public.request_day_cancellation($1, '2026-06-22'::date, '2026-06-27'::date, 'Estaba malo', null, 14) as r",
        [world.agreementId],
      );
      return rows[0]!.r.cancellation_id;
    });

    outsiderId = await asService((client) => createUser(client, 'fuera-dias@example.test'));
  });

  it('both sides read the ticket and its installments; a stranger and anon read nothing', async () => {
    for (const userId of [world.ownerId, world.clientId]) {
      const tickets = await asUser(userId, (client) => client.query('select id from public.day_cancellations'));
      const lines = await asUser(userId, (client) => client.query('select id from public.day_cancellation_lines'));
      expect(tickets.rows).toHaveLength(1);
      expect(lines.rows).toHaveLength(1);
    }

    const stranger = await asUser(outsiderId, (client) => client.query('select id from public.day_cancellations'));
    expect(stranger.rows).toEqual([]);

    await expect(asAnon((client) => client.query('select id from public.day_cancellations'))).rejects.toThrow();
    await expect(asAnon((client) => client.query('select id from public.day_cancellation_lines'))).rejects.toThrow();
  });

  it('no session writes the rows directly', async () => {
    for (const userId of [world.ownerId, world.clientId]) {
      await expectDenied(() =>
        asUser(userId, (client) => client.query("update public.day_cancellations set reason = 'otro' where id = $1", [cancellationId])),
      );
      await expectDenied(() =>
        asUser(userId, (client) => client.query('delete from public.day_cancellation_lines where cancellation_id = $1', [cancellationId])),
      );
    }
  });

  it('the OWNER cannot sign it, a stranger cannot sign it, the CLIENT cannot withdraw or annul it', async () => {
    for (const userId of [world.ownerId, outsiderId]) {
      const signature = await signatureTicket(world, userId);
      await expect(
        asUser(userId, (client) => client.query('select public.confirm_day_cancellation($1, $2)', [cancellationId, signature.ticketId])),
      ).rejects.toThrow();
    }

    await expect(
      asUser(world.clientId, (client) => client.query('select public.withdraw_day_cancellation($1, null)', [cancellationId])),
    ).rejects.toThrow();
    await expect(
      asUser(world.clientId, (client) => client.query("select public.annul_day_cancellation($1, 'x')", [cancellationId])),
    ).rejects.toThrow();
    await expect(
      asUser(world.clientId, (client) =>
        client.query("select public.day_cancellation_preview($1, '2026-06-01'::date, '2026-06-02'::date)", [world.agreementId]),
      ),
    ).rejects.toThrow();
  });

  it('the named CLIENT signs it', async () => {
    const signature = await signatureTicket(world, world.clientId);
    const result = await asUser(world.clientId, async (client) => {
      const { rows } = await client.query<{ r: { cancellation_id: string } }>(
        'select public.confirm_day_cancellation($1, $2) as r',
        [cancellationId, signature.ticketId],
      );
      return rows[0]!.r;
    });
    expect(result.cancellation_id).toBe(cancellationId);
  });
});
