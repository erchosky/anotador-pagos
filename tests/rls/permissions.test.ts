import { beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, expectDenied } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/** Every table the CLIENT must never be able to read or write. */
const PRIVATE_TABLES = [
  'app_settings',
  'agreements',
  'agreement_rates',
  'agreement_pauses',
  'billing_periods',
  'payments',
  'payment_allocations',
  'weekly_reports',
  'weekly_report_blocks',
  'attachments',
  'attachment_versions',
  'attachment_links',
  'accounts',
  'income_sources',
  'expense_categories',
  'finance_transactions',
  'finance_entries',
  'funding_lots',
  'source_allocations',
  'recurring_income_rules',
  'income_expectations',
  'monthly_closures',
  'monthly_closure_events',
  'audit_events',
  'exports',
  'invitations',
  'idempotency_keys',
  'rate_limit_counters',
  'storage_uploads',
  'job_runs',
  'push_subscriptions',
  'payment_proposals',
  'payment_confirmation_requests',
  'payment_confirmation_request_lines',
  'payment_confirmations',
];

describe('row level security', () => {
  let world: World;
  let periodId: string;
  let publishedVersionId: string;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
    periodId = (await listPeriods(world))[0]!.billing_period_id as string;

    await asUser(world.ownerId, async (client) => {
      const report = await client.query<{ ensure_weekly_report: string }>(
        'select public.ensure_weekly_report($1) as ensure_weekly_report',
        [periodId],
      );
      const reportId = report.rows[0]!.ensure_weekly_report;
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        reportId,
        'Semana publicada',
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'Hecho' } }]),
      ]);
      const version = await client.query<{ publish_weekly_report: { version_id: string } }>(
        'select public.publish_weekly_report($1, null, null) as publish_weekly_report',
        [reportId],
      );
      publishedVersionId = version.rows[0]!.publish_weekly_report.version_id;
    });

    await asUser(world.ownerId, (client) =>
      client.query('select public.record_payment($1, 7500, now(), $2, $3, null, null, null, null)', [
        world.agreementId,
        world.methods.paypal,
        world.accounts.paypal,
      ]),
    );

    await asUser(world.ownerId, (client) =>
      client.query('select public.record_expense($1, $2, $3, 2000, current_date, $4, null, null, null)', [
        world.workspaceId,
        world.accounts.paypal,
        world.categories.food,
        'Gasto privado',
      ]),
    );
  });

  it.each(PRIVATE_TABLES)('denies the CLIENT any read of %s', async (table) => {
    const outcome = await asUser(world.clientId, (client) =>
      expectDenied(() => client.query(`select * from public.${table}`)),
    );
    expect(outcome).toMatch(/error|empty/);
  });

  it.each(PRIVATE_TABLES)('denies the CLIENT any write to %s', async (table) => {
    const outcome = await asUser(world.clientId, (client) =>
      expectDenied(() => client.query(`delete from public.${table}`)),
    );
    expect(outcome).toMatch(/error|empty/);
  });

  it.each(PRIVATE_TABLES)('denies an anonymous visitor any read of %s', async (table) => {
    const outcome = await asAnon((client) => expectDenied(() => client.query(`select * from public.${table}`)));
    expect(outcome).toMatch(/error|empty/);
  });

  it('gives the CLIENT no way to see personal finance, not even aggregated', async () => {
    await asUser(world.clientId, async (client) => {
      for (const view of ['account_balances', 'source_available_funds', 'funding_lot_balances', 'expense_funding_breakdown']) {
        const outcome = await expectDenied(() => client.query(`select * from public.${view}`));
        expect(outcome).toMatch(/error|empty/);
      }
    });
  });

  it('lets the CLIENT see only its own published week through the projection', async () => {
    const rows = await asUser(world.clientId, (client) =>
      client.query('select version_id from public.client_weekly_publications'),
    );
    expect(rows.rows).toEqual([{ version_id: publishedVersionId }]);
  });

  it('hides drafts from the CLIENT even through the projection', async () => {
    const second = (await listPeriods(world))[1]!.billing_period_id as string;
    await asUser(world.ownerId, async (client) => {
      const report = await client.query<{ ensure_weekly_report: string }>(
        'select public.ensure_weekly_report($1) as ensure_weekly_report',
        [second],
      );
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.ensure_weekly_report,
        'Borrador',
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'No publicado' } }]),
      ]);
    });

    const visible = await asUser(world.clientId, (client) =>
      client.query('select version_id from public.client_weekly_publications'),
    );
    expect(visible.rows).toHaveLength(1);
  });

  it('shows the CLIENT payment history without a single private field', async () => {
    const columns = await asService((client) =>
      client.query<{ column_name: string }>(
        "select column_name from information_schema.columns where table_name = 'client_payments'",
      ),
    );
    const names = columns.rows.map((row) => row.column_name);
    expect(names).not.toContain('destination_account_id');
    expect(names).not.toContain('notes');
    expect(names).not.toContain('reference');

    const rows = await asUser(world.clientId, (client) =>
      client.query<{ amount_minor: string }>('select amount_minor from public.client_payments'),
    );
    expect(rows.rows).toEqual([{ amount_minor: '7500' }]);
  });

  it('refuses CLIENT calls to owner-only operations', async () => {
    await asUser(world.clientId, async (client) => {
      await expect(
        client.query('select public.record_payment($1, 1000, now(), $2, $3, null, null, null, null)', [
          world.agreementId,
          world.methods.paypal,
          world.accounts.paypal,
        ]),
      ).rejects.toThrow(/forbidden/);
    });

    await asUser(world.clientId, async (client) => {
      await expect(
        client.query('select public.record_expense($1, $2, $3, 100, current_date, null, null, null, null)', [
          world.workspaceId,
          world.accounts.paypal,
          world.categories.food,
        ]),
      ).rejects.toThrow(/forbidden/);
    });

    await asUser(world.clientId, async (client) => {
      await expect(client.query('select public.month_summary($1, current_date)', [world.workspaceId])).rejects.toThrow(
        /forbidden/,
      );
    });

    await asUser(world.clientId, async (client) => {
      await expect(
        client.query('select public.close_month($1, current_date, null)', [world.workspaceId]),
      ).rejects.toThrow(/forbidden/);
    });
  });

  it('refuses a CLIENT attempt to bootstrap a second owner', async () => {
    await asUser(world.clientId, async (client) => {
      await expect(
        client.query('select public.setup_workspace($1, $2)', [world.clientId, 'Intruso']),
      ).rejects.toThrow();
    });
  });

  it('lets the CLIENT comment on a published week but not on anything else', async () => {
    await asUser(world.clientId, (client) =>
      client.query(
        `insert into public.comments (workspace_id, subject_id, author_id, body)
         values ($1, $2, $3, 'Gracias por el resumen')`,
        [world.workspaceId, publishedVersionId, world.clientId],
      ),
    );

    const visible = await asUser(world.clientId, (client) =>
      client.query<{ body: string }>('select body from public.comments'),
    );
    expect(visible.rows).toEqual([{ body: 'Gracias por el resumen' }]);

    // Not on an arbitrary id, and never as somebody else.
    await asUser(world.clientId, async (client) => {
      await expect(
        client.query(
          `insert into public.comments (workspace_id, subject_id, author_id, body)
           values ($1, gen_random_uuid(), $2, 'Fantasma')`,
          [world.workspaceId, world.clientId],
        ),
      ).rejects.toThrow();
    });

    await asUser(world.clientId, async (client) => {
      await expect(
        client.query(
          `insert into public.comments (workspace_id, subject_id, author_id, body)
           values ($1, $2, $3, 'Suplantación')`,
          [world.workspaceId, publishedVersionId, world.ownerId],
        ),
      ).rejects.toThrow();
    });
  });

  it('keeps notifications private to their recipient', async () => {
    const clientRows = await asUser(world.clientId, (client) =>
      client.query<{ user_id: string }>('select user_id from public.notifications'),
    );
    expect(clientRows.rows.every((row) => row.user_id === world.clientId)).toBe(true);

    const ownerRows = await asUser(world.ownerId, (client) =>
      client.query<{ user_id: string }>('select user_id from public.notifications'),
    );
    expect(ownerRows.rows.every((row) => row.user_id === world.ownerId)).toBe(true);
  });

  it('lets sessions read views and never write them, whatever the platform granted by default', async () => {
    // Supabase hands ALL on every new relation to anon and authenticated by
    // default ACL; a view recreated by a migration kept it (0055). Two of the
    // views are auto-updatable and run as their owner: a write through them
    // would bypass every policy.
    const { rows } = await asService((client) =>
      client.query<{ v: string; anon: boolean; writes: boolean }>(
        `select c.relname as v,
                has_table_privilege('anon', c.oid, 'select') as anon,
                (has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update')
                 or has_table_privilege('authenticated', c.oid, 'delete') or has_table_privilege('authenticated', c.oid, 'truncate')) as writes
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'v'
          order by 1`,
      ),
    );
    expect(rows.length).toBeGreaterThan(15);
    expect(rows.filter((row) => row.anon || row.writes).map((row) => row.v)).toEqual([]);
  });

  it('never leaves a table without RLS or without policies', async () => {
    const withoutRls = await asService((client) => client.query('select * from app.tables_without_rls()'));
    const withoutPolicies = await asService((client) => client.query('select * from app.tables_without_policies()'));

    expect(withoutRls.rows).toEqual([]);
    expect(withoutPolicies.rows).toEqual([]);
  });

  it('gives the OWNER read access to the audit trail and nobody else', async () => {
    const owner = await asUser(world.ownerId, (client) => client.query('select * from public.audit_events'));
    expect(owner.rows.length).toBeGreaterThan(0);

    const outcome = await asUser(world.clientId, (client) =>
      expectDenied(() => client.query('select * from public.audit_events')),
    );
    expect(outcome).toMatch(/error|empty/);
  });

  it('keeps the audit trail append-only even for the OWNER', async () => {
    // The OWNER's session holds SELECT only: a delete is refused outright.
    const before = await asUser(world.ownerId, (client) =>
      client.query<{ count: string }>('select count(*)::text from public.audit_events'),
    );

    await expect(asUser(world.ownerId, (client) => client.query('delete from public.audit_events'))).rejects.toThrow(/permission denied/);

    const after = await asUser(world.ownerId, (client) =>
      client.query<{ count: string }>('select count(*)::text from public.audit_events'),
    );
    expect(after.rows[0]!.count).toBe(before.rows[0]!.count);

    // And even a connection that bypasses RLS is stopped by the trigger.
    await asService(async (client) => {
      await expect(client.query('delete from public.audit_events')).rejects.toThrow(/audit_immutable/);
      await expect(client.query("update public.audit_events set summary = 'x'")).rejects.toThrow(/audit_immutable/);
    });
  });
});
