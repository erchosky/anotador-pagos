import { describe, expect, it } from 'vitest';
import { TOGGLE_REACTION_SQL } from '../../src/modules/comments/reaction-sql';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld } from '../helpers/world';

/**
 * Two taps on the same reaction at the same time (a double tap, two tabs)
 * used to race a select against an insert and end in a unique violation. The
 * toggle is one statement now; whatever the interleaving, the reaction ends
 * on or off — one row at most — and nothing errors.
 */
describe('toggling a reaction concurrently', () => {
  async function publishedVersion() {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-10');
    const period = (await listPeriods(world))[0]!.billing_period_id as string;
    const versionId = await asUser(world.ownerId, async (c) => {
      const report = await c.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [period]);
      await c.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [report.rows[0]!.id, 'Semana', JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'hola' } }])]);
      await c.query('select public.publish_weekly_report($1, null, null)', [report.rows[0]!.id]);
      const version = await c.query<{ id: string }>('select id from public.weekly_report_versions where report_id = $1 order by version_number desc limit 1', [report.rows[0]!.id]);
      return version.rows[0]!.id;
    });
    return { world, versionId };
  }

  const toggle = (userId: string, versionId: string, workspaceId: string) =>
    asUser(userId, async (c) => (await c.query<{ removed: number; added: number }>(TOGGLE_REACTION_SQL, [versionId, userId, '👍', workspaceId])).rows[0]!);

  const count = (versionId: string) =>
    asService(async (c) => Number((await c.query<{ n: string }>("select count(*)::text as n from public.reactions where subject_id = $1 and emoji = '👍'", [versionId])).rows[0]!.n));

  it('a single toggle turns it on, then off', async () => {
    const { world, versionId } = await publishedVersion();
    expect(await toggle(world.clientId, versionId, world.workspaceId)).toEqual({ removed: 0, added: 1 });
    expect(await count(versionId)).toBe(1);
    expect(await toggle(world.clientId, versionId, world.workspaceId)).toEqual({ removed: 1, added: 0 });
    expect(await count(versionId)).toBe(0);
  });

  it('ten taps at once from an empty state: no error, at most one row, and every tap reports a coherent result', async () => {
    const { world, versionId } = await publishedVersion();
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => toggle(world.clientId, versionId, world.workspaceId)));
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(await count(versionId)).toBeLessThanOrEqual(1);
    for (const r of results) {
      if (r.status === 'fulfilled') expect(r.value.removed + r.value.added).toBeLessThanOrEqual(1);
    }
  });

  it('ten taps at once from an "on" state: no error, at most one row', async () => {
    const { world, versionId } = await publishedVersion();
    await toggle(world.clientId, versionId, world.workspaceId);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => toggle(world.clientId, versionId, world.workspaceId)));
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(await count(versionId)).toBeLessThanOrEqual(1);
  });

  it('the OWNER and the CLIENT reacting at once each get their own row', async () => {
    const { world, versionId } = await publishedVersion();
    await Promise.all([toggle(world.clientId, versionId, world.workspaceId), toggle(world.ownerId, versionId, world.workspaceId)]);
    expect(await count(versionId)).toBe(2);
  });
});
