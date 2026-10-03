import { beforeEach, describe, expect, it } from 'vitest';
import { asServiceAs, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

async function draftFor(world: World, periodId: string) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ ensure_weekly_report: string }>(
      'select public.ensure_weekly_report($1) as ensure_weekly_report',
      [periodId],
    );
    return rows[0]!.ensure_weekly_report;
  });
}

async function saveDraft(world: World, reportId: string, version: number, blocks: unknown[], title = 'Semana') {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ save_weekly_report_draft: { draft_version: number } }>(
      'select public.save_weekly_report_draft($1, $2, $3, $4::jsonb) as save_weekly_report_draft',
      [reportId, version, title, JSON.stringify(blocks)],
    );
    return rows[0]!.save_weekly_report_draft;
  });
}

async function publish(world: World, reportId: string, key: string | null = null) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ publish_weekly_report: { version_id: string; version_number: number } }>(
      'select public.publish_weekly_report($1, $2, $3) as publish_weekly_report',
      [reportId, null, key],
    );
    return rows[0]!.publish_weekly_report;
  });
}

const TEXT_BLOCK = [{ type: 'PARAGRAPH', content: { text: 'Trabajo de la semana' } }];

describe('weekly reports', () => {
  let world: World;
  let periodId: string;
  let reportId: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
    periodId = (await listPeriods(world))[0]!.billing_period_id as string;
    reportId = await draftFor(world, periodId);
  });

  it('creates at most one draft per week', async () => {
    expect(await draftFor(world, periodId)).toBe(reportId);
  });

  it('rejects a stale editor instead of overwriting (BR-136)', async () => {
    await saveDraft(world, reportId, 1, TEXT_BLOCK);
    await expect(saveDraft(world, reportId, 1, TEXT_BLOCK)).rejects.toThrow(/version_conflict/);
  });

  it('publishes an immutable snapshot and notifies the client', async () => {
    await saveDraft(world, reportId, 1, TEXT_BLOCK);
    const version = await publish(world, reportId);

    expect(version.version_number).toBe(1);

    const blocks = await asUser(world.ownerId, (client) =>
      client.query('select position, type, content from public.weekly_report_version_blocks where version_id = $1', [
        version.version_id,
      ]),
    );
    expect(blocks.rows).toEqual([
      { position: 0, type: 'PARAGRAPH', content: { text: 'Trabajo de la semana' } },
    ]);

    const notifications = await asUser(world.clientId, (client) =>
      client.query<{ type: string }>('select type from public.notifications where user_id = $1', [world.clientId]),
    );
    expect(notifications.rows.map((row) => row.type)).toContain('WEEK_PUBLISHED');
  });

  it('never mutates a publication in place', async () => {
    await saveDraft(world, reportId, 1, TEXT_BLOCK);
    const version = await publish(world, reportId);

    // The OWNER's session has no UPDATE on published versions at all; the
    // immutability trigger stands behind that for privileged paths.
    await expect(
      asUser(world.ownerId, (client) =>
        client.query('update public.weekly_report_version_blocks set content = $1 where version_id = $2', [{ text: 'editado' }, version.version_id]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asServiceAs(world.ownerId, (client) =>
        client.query('update public.weekly_report_version_blocks set content = $1 where version_id = $2', [{ text: 'editado' }, version.version_id]),
      ),
    ).rejects.toThrow(/publication_immutable/);

    await expect(
      asUser(world.ownerId, (client) => client.query('update public.weekly_report_versions set content_hash = $1 where id = $2', ['tampered', version.version_id])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asServiceAs(world.ownerId, (client) => client.query('update public.weekly_report_versions set content_hash = $1 where id = $2', ['tampered', version.version_id])),
    ).rejects.toThrow(/publication_immutable/);
  });

  it('keeps the client on the old version until changes are published again', async () => {
    await saveDraft(world, reportId, 1, TEXT_BLOCK);
    const first = await publish(world, reportId);

    await saveDraft(world, reportId, 2, [
      ...TEXT_BLOCK,
      { type: 'HEADING', content: { text: 'Extra' } },
    ]);

    const visible = await asUser(world.clientId, (client) =>
      client.query<{ version_id: string }>('select version_id from public.client_weekly_publications'),
    );
    expect(visible.rows).toEqual([{ version_id: first.version_id }]);

    const report = await asUser(world.ownerId, (client) =>
      client.query<{ draft_content_hash: string; last_published_hash: string }>(
        'select draft_content_hash, last_published_hash from public.weekly_reports where id = $1',
        [reportId],
      ),
    );
    expect(report.rows[0]!.draft_content_hash).not.toBe(report.rows[0]!.last_published_hash);

    const second = await publish(world, reportId);
    expect(second.version_number).toBe(2);

    const statuses = await asUser(world.ownerId, (client) =>
      client.query<{ version_number: number; status: string }>(
        'select version_number, status from public.weekly_report_versions order by version_number',
      ),
    );
    expect(statuses.rows).toEqual([
      { version_number: 1, status: 'SUPERSEDED' },
      { version_number: 2, status: 'PUBLISHED' },
    ]);
  });

  it('refuses to publish nothing or the same content twice', async () => {
    await expect(publish(world, reportId)).rejects.toThrow(/empty_report/);

    await saveDraft(world, reportId, 1, TEXT_BLOCK);
    await publish(world, reportId);
    await expect(publish(world, reportId)).rejects.toThrow(/nothing_to_publish/);
  });

  it('is idempotent under a double tap', async () => {
    await saveDraft(world, reportId, 1, TEXT_BLOCK);
    const first = await publish(world, reportId, 'publish-key-000001');
    const second = await publish(world, reportId, 'publish-key-000001');
    expect(second.version_id).toBe(first.version_id);
  });

  it('withdraws without deleting, and the client loses access', async () => {
    await saveDraft(world, reportId, 1, TEXT_BLOCK);
    const version = await publish(world, reportId);

    await asUser(world.ownerId, (client) =>
      client.query('select public.withdraw_publication($1, $2)', [version.version_id, 'Datos incorrectos']),
    );

    const clientView = await asUser(world.clientId, (client) =>
      client.query('select * from public.client_weekly_publications'),
    );
    expect(clientView.rows).toHaveLength(0);

    const stored = await asUser(world.ownerId, (client) =>
      client.query<{ status: string; withdraw_reason: string }>(
        'select status, withdraw_reason from public.weekly_report_versions where id = $1',
        [version.version_id],
      ),
    );
    expect(stored.rows[0]).toMatchObject({ status: 'WITHDRAWN', withdraw_reason: 'Datos incorrectos' });
  });

  it('shows the owner exactly what the client sees (preview equivalence)', async () => {
    await saveDraft(world, reportId, 1, TEXT_BLOCK);
    await publish(world, reportId);

    const query = 'select version_id, version_number, title, starts_on, ends_on from public.client_weekly_publications order by starts_on';
    const asOwner = await asUser(world.ownerId, (client) => client.query(query));
    const asClient = await asUser(world.clientId, (client) => client.query(query));

    expect(asOwner.rows).toEqual(asClient.rows);
    expect(asOwner.rows).toHaveLength(1);
  });
});
