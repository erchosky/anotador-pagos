import { beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, expectDenied } from '../helpers/db';
import { createUser, ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Two CLIENTs in one workspace (mission §11.2, §11.3).
 *
 * CLIENT A and CLIENT B each have an agreement with the same OWNER. Nothing of
 * B — weeks, payments, summaries, files, comments, confirmations — is readable
 * by A through any `client_*` view or RPC, and a draft week of A's own
 * agreement does not exist for A at all.
 */
describe('client isolation', () => {
  let world: World;
  let clientB: string;
  let agreementB: string;
  let paymentA: string;
  let paymentB: string;
  let periodA: string;
  let periodB: string;
  let draftA: string;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });

    // A second agreement, with a second client, in the same workspace.
    ({ clientB, agreementB } = await asService(async (client) => {
      const id = await createUser(client, 'client-b@example.test');
      await client.query(`insert into public.profiles (id, display_name) values ($1, 'Cliente B')`, [id]);
      await client.query(`insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`, [
        world.workspaceId,
        id,
      ]);
      const agreement = await client.query<{ id: string }>(
        `insert into public.agreements (workspace_id, client_user_id, name, status, starts_on)
         values ($1, $2, 'Acuerdo B', 'ACTIVE', '2026-06-01') returning id`,
        [world.workspaceId, id],
      );
      await client.query(
        `insert into public.agreement_rates (workspace_id, agreement_id, amount_minor, effective_from)
         values ($1, $2, 36000, '2026-06-01')`,
        [world.workspaceId, agreement.rows[0]!.id],
      );
      return { clientB: id, agreementB: agreement.rows[0]!.id };
    }));

    await ensurePeriods(world, '2026-06-24');
    const periods = await listPeriods(world);
    const ofA = periods.filter((p) => Number(p.amount_due_minor) === 7500);
    const ofB = periods.filter((p) => Number(p.amount_due_minor) === 9000);
    periodA = ofA[0]!.billing_period_id as string;
    draftA = ofA[1]!.billing_period_id as string;
    periodB = ofB[0]!.billing_period_id as string;

    await asUser(world.ownerId, async (client) => {
      for (const [period, title] of [
        [periodA, 'Semana A'],
        [periodB, 'Semana B'],
      ] as const) {
        const report = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [period]);
        await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
          report.rows[0]!.id,
          title,
          JSON.stringify([{ type: 'PARAGRAPH', content: { text: title } }]),
        ]);
        await client.query('select public.publish_weekly_report($1, null, null)', [report.rows[0]!.id]);
      }
      // A draft for A's second week: saved, never published.
      const draft = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [draftA]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        draft.rows[0]!.id,
        'Borrador A',
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'secreto' } }]),
      ]);

      const a = await client.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, null, null) as r',
        [world.agreementId, '2026-06-09T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );
      const b = await client.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 9000, $2::timestamptz, $3, $4, null, null, null, null) as r',
        [agreementB, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );
      paymentA = a.rows[0]!.r.payment_id;
      paymentB = b.rows[0]!.r.payment_id;

      await client.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentB, 'b'.repeat(40)]);
    });
  });

  it('each CLIENT sees only its own agreement', async () => {
    const a = await asUser(world.clientId, (c) => c.query<{ id: string }>('select id from public.client_agreements'));
    const b = await asUser(clientB, (c) => c.query<{ id: string }>('select id from public.client_agreements'));
    expect(a.rows.map((r) => r.id)).toEqual([world.agreementId]);
    expect(b.rows.map((r) => r.id)).toEqual([agreementB]);
  });

  it('weeks, publications, blocks and summaries are per agreement', async () => {
    const periods = await asUser(world.clientId, (c) =>
      c.query<{ agreement_id: string }>('select agreement_id from public.client_billing_periods'),
    );
    expect(new Set(periods.rows.map((r) => r.agreement_id))).toEqual(new Set([world.agreementId]));

    const publications = await asUser(world.clientId, (c) =>
      c.query<{ title: string }>('select title from public.client_weekly_publications'),
    );
    expect(publications.rows.map((r) => r.title)).toEqual(['Semana A']);

    const blocks = await asUser(world.clientId, (c) =>
      c.query<{ content: { text: string } }>('select content from public.client_publication_blocks'),
    );
    expect(blocks.rows.map((r) => r.content.text)).toEqual(['Semana A']);

    const months = await asUser(world.clientId, (c) =>
      c.query<{ agreement_id: string; generated_minor: string }>(
        'select agreement_id, generated_minor from public.client_monthly_summary',
      ),
    );
    // A's four started weeks of June (0047), none of B's.
    expect(months.rows).toEqual([{ agreement_id: world.agreementId, generated_minor: '30000' }]);
  });

  it('payments, weeks of payments and refunds are per agreement', async () => {
    const history = await asUser(world.clientId, (c) => c.query<{ id: string }>('select id from public.client_payment_history'));
    expect(history.rows.map((r) => r.id)).toEqual([paymentA]);

    const weeks = await asUser(world.clientId, (c) =>
      c.query<{ payment_id: string }>('select payment_id from public.client_payment_weeks'),
    );
    expect(new Set(weeks.rows.map((r) => r.payment_id))).toEqual(new Set([paymentA]));

    const plain = await asUser(world.clientId, (c) => c.query<{ id: string }>('select id from public.client_payments'));
    expect(plain.rows.map((r) => r.id)).toEqual([paymentA]);

    const byId = await asUser(world.clientId, (c) =>
      c.query('select id from public.client_payment_history where id = $1', [paymentB]),
    );
    expect(byId.rows).toHaveLength(0);
  });

  it("CLIENT A cannot read CLIENT B's confirmation request, by id or by RPC", async () => {
    const requests = await asUser(world.clientId, (c) =>
      c.query('select id from public.payment_confirmation_requests where payment_id = $1', [paymentB]),
    );
    expect(requests.rows).toHaveLength(0);

    const lines = await asUser(world.clientId, (c) =>
      c.query('select id from public.payment_confirmation_request_lines'),
    );
    expect(lines.rows).toHaveLength(0);

    const state = await asUser(world.clientId, async (c) => {
      const { rows } = await c.query<{ r: { found: boolean } }>('select public.confirmation_request_for_payment($1) as r', [
        paymentB,
      ]);
      return rows[0]!.r;
    });
    expect(state.found).toBe(false);

    const pending = await asUser(world.clientId, async (c) => {
      const { rows } = await c.query<{ r: unknown[] }>('select public.pending_confirmations_for_client() as r');
      return rows[0]!.r;
    });
    expect(pending).toEqual([]);

    const coverage = asUser(world.clientId, (c) => c.query('select public.coverage_summary($1)', [agreementB]));
    await expect(coverage).rejects.toThrow(/forbidden/);
  });

  it("CLIENT A cannot comment on CLIENT B's publication", async () => {
    const versionB = await asService((c) =>
      c.query<{ id: string }>(
        `select v.id from public.weekly_report_versions v
         join public.weekly_reports wr on wr.id = v.report_id where wr.billing_period_id = $1`,
        [periodB],
      ),
    );
    const result = await expectDenied(() =>
      asUser(world.clientId, (c) =>
        c.query(
          `insert into public.comments (workspace_id, subject_id, author_id, body) values ($1, $2, $3, 'hola')`,
          [world.workspaceId, versionB.rows[0]!.id, world.clientId],
        ),
      ),
    );
    expect(result).toBe('error');
  });

  it('a started week exists for its own CLIENT even as a draft, but the draft itself never does (0047)', async () => {
    const visible = await asUser(world.clientId, (c) =>
      c.query<{ id: string; is_published: boolean; outstanding_minor: string }>('select id, is_published, outstanding_minor::text from public.client_billing_periods where id = $1', [draftA]),
    );
    expect(visible.rows).toEqual([{ id: draftA, is_published: false, outstanding_minor: '7500' }]);

    const months = await asUser(world.clientId, (c) =>
      c.query<{ week_count: string; outstanding_minor: string }>(
        'select week_count, outstanding_minor from public.client_monthly_summary',
      ),
    );
    // Four started weeks of June: the published one paid, the other three owed.
    expect(months.rows[0]).toEqual({ week_count: '4', outstanding_minor: '22500' });

    // A future week does not exist for the CLIENT yet.
    const future = await asService((c) => c.query<{ n: string }>(`select count(*)::text as n from public.billing_periods where agreement_id = $1 and starts_on > current_date`, [world.agreementId]));
    if (Number(future.rows[0]!.n) > 0) {
      const seen = await asUser(world.clientId, (c) => c.query(`select id from public.client_billing_periods where starts_on > current_date`));
      expect(seen.rows).toHaveLength(0);
    }

    const blocks = await asUser(world.clientId, (c) =>
      c.query(`select id from public.client_publication_blocks where content ->> 'text' = 'secreto'`),
    );
    expect(blocks.rows).toHaveLength(0);
  });

  it('the OWNER still sees both agreements through the same views', async () => {
    const agreements = await asUser(world.ownerId, (c) => c.query<{ id: string }>('select id from public.client_agreements'));
    expect(new Set(agreements.rows.map((r) => r.id))).toEqual(new Set([world.agreementId, agreementB]));
  });

  it('every client_* view: what A sees and what B sees never overlap, and the OWNER sees the union (final QA §7)', async () => {
    const views = await asService((c) =>
      c.query<{ name: string }>(
        `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'v' and (c.relname like 'client\\_%' or c.relname = 'confirmed_billing_periods')
            and has_table_privilege('authenticated', c.oid, 'select') -- client_payment_proposals is dormant (0050): nobody's session can read it
          order by 1`,
      ),
    );
    expect(views.rows.length).toBeGreaterThanOrEqual(12);

    const dump = (userId: string) =>
      asUser(userId, async (c) => {
        const out: Record<string, string[]> = {};
        for (const { name } of views.rows) {
          const { rows } = await c.query(`select * from public.${name}`);
          out[name] = rows.map((row) => JSON.stringify(row)).sort();
        }
        return out;
      });
    const [a, b, owner] = await Promise.all([dump(world.clientId), dump(clientB), dump(world.ownerId)]);

    for (const { name } of views.rows) {
      const seenByA = new Set(a[name]);
      const overlap = b[name]!.filter((row) => seenByA.has(row));
      expect(overlap, `${name}: CLIENT B sees a row of CLIENT A`).toEqual([]);
      // Nothing of B's identity leaks into A's rows, and vice versa.
      expect(a[name]!.join('\n')).not.toContain(agreementB);
      expect(a[name]!.join('\n')).not.toContain(clientB);
      expect(b[name]!.join('\n')).not.toContain(world.agreementId);
      expect(b[name]!.join('\n')).not.toContain(world.clientId);
      const union = new Set([...a[name]!, ...b[name]!]);
      for (const row of union) expect(owner[name], `${name}: the OWNER preview misses a row`).toContain(row);
    }
    // Both clients have data in the views that matter, so the test proves something.
    for (const name of ['client_agreements', 'client_billing_periods', 'client_payments', 'client_payment_history', 'client_weekly_publications', 'client_monthly_summary']) {
      expect(a[name]!.length, `${name} for A`).toBeGreaterThan(0);
      expect(b[name]!.length, `${name} for B`).toBeGreaterThan(0);
    }
  });
});
