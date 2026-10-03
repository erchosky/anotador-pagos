import { beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { issueTicket, registerAttachment } from '../helpers/storage';
import { createUser, ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Final QA §6: who can reach which file, through every door the application
 * has — `readable_attachments` (the only gate a signed URL passes through),
 * the CLIENT views, `entity_attachments`, and the tables themselves — for the
 * OWNER, the CLIENT of the agreement and a second CLIENT of another agreement
 * in the same workspace.
 */
type Who = 'owner' | 'clientA' | 'clientB';

async function register(world: World) {
  return (await registerAttachment(world, 'IMAGE', { filename: 'foto.png' })).attachment_id;
}

describe('attachment access matrix', () => {
  let world: World;
  const ids: Record<Who, string> = { owner: '', clientA: '', clientB: '' };
  let paymentA: string;
  let expenseA: string;
  let periodA: string;
  let periodA2: string;
  let reportA: string;
  let publishedVersionA: string;

  /** Every door at once: ids the user can resolve through the RPC, the views and the tables. */
  async function doors(who: Who, attachmentId: string) {
    return asUser(ids[who], async (client) => {
      const rpc = (await client.query('select attachment_id from public.readable_attachments($1::uuid[])', [[attachmentId]])).rows.length > 0;
      const sharedView = (await client.query('select 1 from public.client_shared_attachments where attachment_id = $1', [attachmentId])).rows.length > 0;
      const receiptView = (await client.query('select 1 from public.client_payment_attachments where attachment_id = $1', [attachmentId])).rows.length > 0;
      const table = (await client.query('select 1 from public.attachments where id = $1', [attachmentId])).rows.length > 0;
      const versions = (await client.query('select 1 from public.attachment_versions where attachment_id = $1', [attachmentId])).rows.length > 0;
      const links = (await client.query('select 1 from public.attachment_links where attachment_id = $1', [attachmentId])).rows.length > 0;
      const entity = await client
        .query(`select 1 from public.entity_attachments('PAYMENT', $1) where attachment_id = $2`, [paymentA, attachmentId])
        .then((r) => r.rows.length > 0)
        .catch(() => false);
      return { rpc, sharedView, receiptView, table, versions, links, entity };
    });
  }

  const NONE = { rpc: false, sharedView: false, receiptView: false, table: false, versions: false, links: false, entity: false };

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    ids.owner = world.ownerId;
    ids.clientA = world.clientId;
    ids.clientB = await asService(async (client) => {
      const id = await createUser(client, 'client-b@example.test');
      await client.query(`insert into public.profiles (id, display_name) values ($1, 'Cliente B')`, [id]);
      await client.query(`insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`, [world.workspaceId, id]);
      const agreement = await client.query<{ id: string }>(
        `insert into public.agreements (workspace_id, client_user_id, name, status, starts_on) values ($1, $2, 'Acuerdo B', 'ACTIVE', '2026-06-01') returning id`,
        [world.workspaceId, id],
      );
      await client.query(`insert into public.agreement_rates (workspace_id, agreement_id, amount_minor, effective_from) values ($1, $2, 9000, '2026-06-01')`, [
        world.workspaceId,
        agreement.rows[0]!.id,
      ]);
      return id;
    });
    await ensurePeriods(world, '2026-06-24');
    const ofA = (await listPeriods(world)).filter((p) => Number(p.amount_due_minor) === 7500);
    periodA = ofA[0]!.billing_period_id as string;
    periodA2 = ofA[1]!.billing_period_id as string;
    ({ paymentA, expenseA } = await asUser(world.ownerId, async (client) => {
      const payment = await client.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r',
        [world.agreementId, '2026-06-10T10:00:00Z', world.methods.cash, world.accounts.cash, JSON.stringify([{ billing_period_id: periodA, amount_minor: 7500 }])],
      );
      const expense = await client.query<{ r: { transaction_id: string } }>(
        'select public.record_expense($1, $2, $3, 2000::bigint, $4::date, $5, null, null, null) as r',
        [world.workspaceId, world.accounts.cash, world.categories.food, '2026-06-12', 'Comida'],
      );
      return { paymentA: payment.rows[0]!.r.payment_id, expenseA: expense.rows[0]!.r.transaction_id };
    }));
  });

  it('a receipt shared on CLIENT A’s payment: OWNER yes, CLIENT A yes, CLIENT B no', async () => {
    const file = await register(world);
    await asUser(world.ownerId, (client) => client.query('select public.link_attachment($1, $2, $3, true)', [file, 'PAYMENT', paymentA]));
    expect(await doors('owner', file)).toMatchObject({ rpc: true, table: true, versions: true, links: true, entity: true });
    expect(await doors('clientA', file)).toEqual({ ...NONE, rpc: true, receiptView: true });
    expect(await doors('clientB', file)).toEqual(NONE);
  });

  it('a private receipt on CLIENT A’s payment: OWNER yes, CLIENT A no, CLIENT B no', async () => {
    const file = await register(world);
    await asUser(world.ownerId, (client) => client.query('select public.link_attachment($1, $2, $3, false)', [file, 'PAYMENT', paymentA]));
    expect((await doors('owner', file)).rpc).toBe(true);
    expect(await doors('clientA', file)).toEqual(NONE);
    expect(await doors('clientB', file)).toEqual(NONE);
  });

  it('a file on an OWNER expense: OWNER yes, nobody else, whatever the share flag said', async () => {
    const file = await register(world);
    await asUser(world.ownerId, (client) => client.query('select public.link_attachment($1, $2, $3, true)', [file, 'FINANCE_TRANSACTION', expenseA]));
    expect((await doors('owner', file)).rpc).toBe(true);
    expect(await doors('clientA', file)).toEqual(NONE);
    expect(await doors('clientB', file)).toEqual(NONE);
  });

  it('a file in CLIENT A’s week: nobody but the OWNER while a draft; A and the OWNER once published; back to the OWNER when withdrawn', async () => {
    const file = await register(world);
    reportA = await asUser(world.ownerId, async (client) => {
      const report = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [periodA2]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.id,
        'Con foto',
        JSON.stringify([{ type: 'IMAGE', content: { caption: 'La tienda' }, attachment_id: file }]),
      ]);
      return report.rows[0]!.id;
    });

    // Draft.
    expect((await doors('owner', file)).rpc).toBe(true);
    expect(await doors('clientA', file)).toEqual(NONE);
    expect(await doors('clientB', file)).toEqual(NONE);

    // Published.
    publishedVersionA = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ r: { version_id: string } }>('select public.publish_weekly_report($1, null, null) as r', [reportA]);
      return rows[0]!.r.version_id;
    });
    expect((await doors('owner', file)).rpc).toBe(true);
    expect(await doors('clientA', file)).toEqual({ ...NONE, rpc: true, sharedView: true });
    expect(await doors('clientB', file)).toEqual(NONE);
    // …and B cannot read the publication itself either.
    const blocksForB = await asUser(ids.clientB, (client) => client.query('select 1 from public.client_publication_blocks where version_id = $1', [publishedVersionA]));
    expect(blocksForB.rows).toHaveLength(0);

    // Withdrawn.
    await asUser(world.ownerId, (client) => client.query('select public.withdraw_publication($1, $2)', [publishedVersionA, 'Foto equivocada']));
    expect((await doors('owner', file)).rpc).toBe(true);
    expect(await doors('clientA', file)).toEqual(NONE);
    expect(await doors('clientB', file)).toEqual(NONE);
    const visibility = await asService((client) => client.query<{ visibility: string }>('select visibility::text as visibility from public.attachments where id = $1', [file]));
    expect(visibility.rows[0]!.visibility).toBe('PRIVATE');
  });

  it('a CLIENT cannot register, link, share, unlink or delete a file, nor see another CLIENT’s', async () => {
    const file = await register(world);
    for (const who of ['clientA', 'clientB'] as const) {
      const ticket = await issueTicket({ workspaceId: world.workspaceId, userId: ids[who], purpose: 'ATTACHMENT' });
      await expect(
        asUser(ids[who], (client) =>
          client.query(`select public.register_attachment($1, 'IMAGE'::public.attachment_kind, $2, 'x.png', null)`, [
            world.workspaceId,
            ticket.ticketId,
          ]),
        ),
      ).rejects.toThrow(/forbidden/);
      for (const sql of [
        ['select public.link_attachment($1, $2, $3, true)', [file, 'PAYMENT', paymentA]],
        ['select public.set_attachment_shared($1, $2, $3, true)', [file, 'PAYMENT', paymentA]],
        ['select public.unlink_attachment($1, $2, $3)', [file, 'PAYMENT', paymentA]],
        ['select public.delete_attachment($1)', [file]],
      ] as const) {
        await expect(asUser(ids[who], (client) => client.query(sql[0], [...sql[1]]))).rejects.toThrow(/forbidden|not_found/);
      }
    }
  });
});
