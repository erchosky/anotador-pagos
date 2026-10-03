import { describe, expect, it } from 'vitest';
import { asAnon, asService, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld } from '../helpers/world';

/**
 * V1 lockdown. Invitations and payment proposals are OUT OF V1: 0050 revoked
 * them from every session and 0052 removed them from the schema altogether
 * (they never held a row). "Dormant" now means "does not exist": no function
 * to call, no table to read, for anyone — the service role included — and the
 * live V1 path (record, ask, sign) is untouched.
 */
const GONE_FUNCTIONS = [
  'propose_payment', 'accept_payment_proposal', 'reject_payment_proposal', 'cancel_payment_proposal',
  'create_invitation', 'list_invitations', 'redeem_invitation', 'inspect_invitation',
];
const GONE_RELATIONS = ['payment_proposals', 'client_payment_proposals', 'invitations'];

describe('the dormant surface is gone', () => {
  it('none of the eight functions exists, for any role', async () => {
    const { rows } = await asService((c) =>
      c.query<{ proname: string }>(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = any($1)`, [GONE_FUNCTIONS]),
    );
    expect(rows).toEqual([]);
  });

  it('none of the three relations exists', async () => {
    const { rows } = await asService((c) => c.query<{ relname: string }>(`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and relname = any($1)`, [GONE_RELATIONS]));
    expect(rows).toEqual([]);
  });

  it.each([['OWNER'], ['CLIENT'], ['anon']])('%s calling propose_payment or create_invitation gets "does not exist", never a business error', async (who) => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    const run = (sql: string) =>
      who === 'anon' ? asAnon((c) => c.query(sql)) : asUser(who === 'OWNER' ? world.ownerId : world.clientId, (c) => c.query(sql));
    await expect(run(`select public.propose_payment('00000000-0000-4000-8000-000000000000', 1::bigint, now(), null, '00000000-0000-4000-8000-000000000000', null, null, null, null)`)).rejects.toThrow(/does not exist/);
    await expect(run(`select public.create_invitation('00000000-0000-4000-8000-000000000000', 'x@example.test', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 7)`)).rejects.toThrow(/does not exist/);
    await expect(run('select * from public.payment_proposals')).rejects.toThrow(/does not exist/);
    await expect(run('select * from public.invitations')).rejects.toThrow(/does not exist/);
  });

  it('mark_viewed knows only confirmation requests and publications', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await expect(asUser(world.clientId, (c) => c.query(`select public.mark_viewed('proposal', '00000000-0000-4000-8000-000000000000')`))).rejects.toThrow(/invalid_kind/);
  });

  it('the live V1 path is untouched: the OWNER records and asks, the CLIENT confirms', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const weekA = (await listPeriods(world))[0]!.billing_period_id as string;
    const { rows } = await asUser(world.ownerId, (c) =>
      c.query<{ r: { payment_id: string } }>('select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r', [
        world.agreementId, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, JSON.stringify([{ billing_period_id: weekA, amount_minor: 7500 }]),
      ]),
    );
    const request = await asUser(world.ownerId, (c) => c.query<{ r: { request_id: string } }>('select public.request_payment_confirmation($1, null, $2, 14) as r', [rows[0]!.r.payment_id, 'v'.repeat(40)]));
    expect(request.rows[0]!.r.request_id).toBeTruthy();
    const readable = await asUser(world.clientId, (c) => c.query<{ r: { found: boolean; can_confirm: boolean } }>('select public.confirmation_request_by_token($1) as r', ['v'.repeat(40)]));
    expect(readable.rows[0]!.r).toMatchObject({ found: true, can_confirm: true });
  });
});
