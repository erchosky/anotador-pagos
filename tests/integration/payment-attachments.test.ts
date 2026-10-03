import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, expectDenied } from '../helpers/db';
import { registerAttachment } from '../helpers/storage';
import { createUser, ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Files on payments and movements (fix pack §8) and the OWNER's private note on
 * a week (§10): who can read what, through every door — views, RPCs and the
 * tables themselves.
 */
const register = (world: World, kind: 'IMAGE' | 'DOCUMENT' = 'IMAGE') =>
  registerAttachment(world, kind, { filename: kind === 'IMAGE' ? 'recibo.png' : 'ticket.pdf' });

const readable = (userId: string, ids: string[]) =>
  asUser(userId, (client) => client.query('select attachment_id from public.readable_attachments($1::uuid[])', [ids]));

const clientReceipts = (userId: string, paymentId: string) =>
  asUser(userId, (client) =>
    client.query<{ attachment_id: string }>('select attachment_id from public.client_payment_attachments where payment_id = $1', [paymentId]),
  );

describe('files on payments and movements', () => {
  let world: World;
  let clientB: string;
  let paymentA: string;
  let expenseId: string;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    clientB = await asService(async (client) => {
      const id = await createUser(client, 'client-b@example.test');
      await client.query(`insert into public.profiles (id, display_name) values ($1, 'Cliente B')`, [id]);
      await client.query(`insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`, [world.workspaceId, id]);
      await client.query(
        `insert into public.agreements (workspace_id, client_user_id, name, status, starts_on) values ($1, $2, 'Acuerdo B', 'ACTIVE', '2026-06-01')`,
        [world.workspaceId, id],
      );
      return id;
    });
    await ensurePeriods(world, '2026-06-24');
    const period = (await listPeriods(world))[0]!.billing_period_id as string;
    ({ paymentA, expenseId } = await asUser(world.ownerId, async (client) => {
      const payment = await client.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r',
        [world.agreementId, '2026-06-10T10:00:00Z', world.methods.cash, world.accounts.cash, JSON.stringify([{ billing_period_id: period, amount_minor: 7500 }])],
      );
      const expense = await client.query<{ r: { transaction_id: string } }>(
        'select public.record_expense($1, $2, $3, 2000::bigint, $4::date, $5, null, null, null) as r',
        [world.workspaceId, world.accounts.cash, world.categories.food, '2026-06-12', 'Comida'],
      );
      return { paymentA: payment.rows[0]!.r.payment_id, expenseId: expense.rows[0]!.r.transaction_id };
    }));
  });

  it('a receipt attached without sharing stays private to the OWNER', async () => {
    const { attachment_id } = await register(world);
    await asUser(world.ownerId, (client) => client.query('select public.link_attachment($1, $2, $3, false)', [attachment_id, 'PAYMENT', paymentA]));

    expect((await readable(world.ownerId, [attachment_id])).rows).toHaveLength(1);
    expect((await readable(world.clientId, [attachment_id])).rows).toHaveLength(0);
    expect((await clientReceipts(world.clientId, paymentA)).rows).toHaveLength(0);
    const listed = await asUser(world.ownerId, (client) =>
      client.query<{ visibility: string }>(`select visibility::text as visibility from public.entity_attachments('PAYMENT', $1)`, [paymentA]),
    );
    expect(listed.rows.map((r) => r.visibility)).toContain('PRIVATE');
  });

  it('a shared receipt is readable by the CLIENT of that payment, never by CLIENT B, and can be taken back', async () => {
    const { attachment_id } = await register(world);
    await asUser(world.ownerId, (client) => client.query('select public.link_attachment($1, $2, $3, true)', [attachment_id, 'PAYMENT', paymentA]));

    expect((await readable(world.clientId, [attachment_id])).rows).toHaveLength(1);
    expect((await clientReceipts(world.clientId, paymentA)).rows.map((r) => r.attachment_id)).toContain(attachment_id);
    // CLIENT B: not through the RPC, not through the view, not through the tables.
    expect((await readable(clientB, [attachment_id])).rows).toHaveLength(0);
    expect((await clientReceipts(clientB, paymentA)).rows).toHaveLength(0);
    expect(await expectDenied(() => asUser(clientB, (client) => client.query('select id from public.attachments where id = $1', [attachment_id])))).toBe('empty');
    expect(await expectDenied(() => asUser(clientB, (client) => client.query('select attachment_id from public.attachment_links where attachment_id = $1', [attachment_id])))).toBe('empty');

    // Withdrawn: the file stays, the CLIENT loses it.
    await asUser(world.ownerId, (client) => client.query('select public.set_attachment_shared($1, $2, $3, false)', [attachment_id, 'PAYMENT', paymentA]));
    expect((await readable(world.clientId, [attachment_id])).rows).toHaveLength(0);
    expect((await clientReceipts(world.clientId, paymentA)).rows.map((r) => r.attachment_id)).not.toContain(attachment_id);
    expect((await readable(world.ownerId, [attachment_id])).rows).toHaveLength(1);
  });

  it("an expense ticket is never the CLIENT's, whatever the flag says", async () => {
    const { attachment_id } = await register(world, 'DOCUMENT');
    await asUser(world.ownerId, (client) => client.query('select public.link_attachment($1, $2, $3, true)', [attachment_id, 'FINANCE_TRANSACTION', expenseId]));
    const stored = await asService((client) => client.query<{ visibility: string }>('select visibility::text as visibility from public.attachments where id = $1', [attachment_id]));
    expect(stored.rows[0]!.visibility).toBe('PRIVATE');
    expect((await readable(world.clientId, [attachment_id])).rows).toHaveLength(0);
    expect((await readable(clientB, [attachment_id])).rows).toHaveLength(0);
    expect(await expectDenied(() => asUser(world.clientId, (client) => client.query(`select attachment_id from public.entity_attachments('FINANCE_TRANSACTION', $1)`, [expenseId])))).toBe('empty');
  });

  it('unlinking removes the link, and a file nobody uses any more is retired', async () => {
    const { attachment_id } = await register(world);
    await asUser(world.ownerId, (client) => client.query('select public.link_attachment($1, $2, $3, true)', [attachment_id, 'PAYMENT', paymentA]));
    await asUser(world.ownerId, (client) => client.query('select public.unlink_attachment($1, $2, $3)', [attachment_id, 'PAYMENT', paymentA]));

    const links = await asService((client) => client.query('select 1 from public.attachment_links where attachment_id = $1', [attachment_id]));
    expect(links.rows).toHaveLength(0);
    // Retired the way the app retires files: archived now, purged after the grace period.
    const file = await asService((client) =>
      client.query<{ archived_at: string | null; pending_deletion_at: string | null }>('select archived_at, pending_deletion_at from public.attachments where id = $1', [attachment_id]),
    );
    expect(file.rows[0]!.archived_at).not.toBeNull();
    expect(file.rows[0]!.pending_deletion_at).not.toBeNull();
    const listed = await asUser(world.ownerId, (client) => client.query(`select attachment_id from public.entity_attachments('PAYMENT', $1)`, [paymentA]));
    expect(listed.rows.map((r) => (r as { attachment_id: string }).attachment_id)).not.toContain(attachment_id);
    expect((await readable(world.clientId, [attachment_id])).rows).toHaveLength(0);
    expect((await clientReceipts(world.clientId, paymentA)).rows.map((r) => r.attachment_id)).not.toContain(attachment_id);
  });

  it('the CLIENT can neither link, share nor unlink anything', async () => {
    const { attachment_id } = await register(world);
    for (const sql of [
      ['select public.link_attachment($1, $2, $3, true)', [attachment_id, 'PAYMENT', paymentA]],
      ['select public.set_attachment_shared($1, $2, $3, true)', [attachment_id, 'PAYMENT', paymentA]],
      ['select public.unlink_attachment($1, $2, $3)', [attachment_id, 'PAYMENT', paymentA]],
    ] as const) {
      await expect(asUser(world.clientId, (client) => client.query(sql[0], [...sql[1]]))).rejects.toThrow(/forbidden|not_found/);
    }
  });
});

describe('owner notes on a week', () => {
  let world: World;
  let periodId: string;
  let reportId: string;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
    periodId = (await listPeriods(world))[0]!.billing_period_id as string;
    reportId = await asUser(world.ownerId, async (client) => {
      const report = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [periodId]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.id,
        'Semana publicada',
        JSON.stringify([{ id: randomUUID(), type: 'PARAGRAPH', content: { text: 'Trabajo hecho' }, attachment_id: null }]),
      ]);
      await client.query('select public.publish_weekly_report($1, 2, null)', [report.rows[0]!.id]);
      await client.query(`update public.weekly_reports set owner_notes = 'SECRETO: le subo la tarifa en octubre' where id = $1`, [report.rows[0]!.id]);
      return report.rows[0]!.id;
    });
  });

  it('exists for the OWNER and for nobody else, through no door', async () => {
    const owner = await asUser(world.ownerId, (client) => client.query<{ owner_notes: string }>('select owner_notes from public.weekly_reports where id = $1', [reportId]));
    expect(owner.rows[0]!.owner_notes).toContain('SECRETO');

    // The table itself: no CLIENT policy at all.
    expect(await expectDenied(() => asUser(world.clientId, (client) => client.query('select owner_notes from public.weekly_reports where id = $1', [reportId])))).toBe('empty');

    // No CLIENT view or RPC carries the column, and none of their output contains the text.
    const columns = await asService((client) =>
      client.query<{ table_name: string }>(
        `select table_name from information_schema.columns
          where table_schema = 'public' and column_name = 'owner_notes' and table_name <> 'weekly_reports'`,
      ),
    );
    expect(columns.rows).toEqual([]);

    const everything = await asUser(world.clientId, async (client) => {
      const parts: string[] = [];
      for (const view of ['client_weekly_publications', 'client_publication_blocks', 'client_billing_periods', 'client_agreements', 'client_monthly_summary']) {
        parts.push(JSON.stringify((await client.query(`select * from public.${view}`)).rows));
      }
      parts.push(JSON.stringify((await client.query('select public.coverage_summary($1) as r', [world.agreementId])).rows));
      return parts.join('\n');
    });
    expect(everything).toContain('Semana publicada');
    expect(everything).not.toContain('SECRETO');

    // The OWNER's preview goes through the same projection, so it cannot leak either.
    const preview = await asUser(world.ownerId, (client) => client.query('select * from public.client_weekly_publications'));
    expect(JSON.stringify(preview.rows)).not.toContain('SECRETO');
  });
});
