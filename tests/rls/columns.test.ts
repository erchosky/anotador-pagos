import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { ensurePeriods, setupWorld, type World } from '../helpers/world';

/**
 * Permission to change a row is not permission to change every column in it.
 *
 * These run as the CLIENT would if it skipped our interface entirely: the
 * `authenticated` role with its own claims, which is exactly what PostgREST
 * hands the database when someone posts to the REST endpoint with their own
 * token. Nothing here goes through a server action, because a server action is
 * not what an attacker would use.
 */

/**
 * Asserts that an attempt left the column exactly as it was.
 *
 * Whether the database refuses loudly (a column grant, a trigger) or silently
 * (no policy matches, zero rows updated) is an implementation detail. What must
 * hold either way is that the value did not move, so that is what is asserted.
 */
async function expectUnchanged(
  table: string,
  column: string,
  id: string,
  attempt: () => Promise<unknown>,
): Promise<void> {
  const read = async () =>
    asService(async (client) => {
      const { rows } = await client.query(`select ${column}::text as value from public.${table} where id = $1`, [id]);
      return (rows[0] as { value: string | null } | undefined)?.value ?? null;
    });

  const before = await read();
  await attempt().catch(() => undefined);
  expect(await read()).toBe(before);
}

async function notificationFor(world: World): Promise<string> {
  return asService(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `insert into public.notifications (workspace_id, user_id, type, entity_type, payload, deep_link)
       values ($1, $2, 'WEEK_PUBLISHED', 'billing_period', '{"weeks":1}'::jsonb, '/cliente/semanas')
       returning id`,
      [world.workspaceId, world.clientId],
    );
    return rows[0]!.id;
  });
}

describe('what the CLIENT may change on its own notification', () => {
  let world: World;
  let notification: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    notification = await notificationFor(world);
  });

  it('marks it as read', async () => {
    await asUser(world.clientId, (client) =>
      client.query('update public.notifications set read_at = now() where id = $1', [notification]),
    );

    const read = await asService(async (client) => {
      const { rows } = await client.query<{ read_at: string | null }>(
        'select read_at from public.notifications where id = $1',
        [notification],
      );
      return rows[0]!.read_at;
    });
    expect(read).not.toBeNull();
  });

  it('cannot rewrite the payload', async () => {
    await expectUnchanged('notifications', 'payload', notification, () =>
      asUser(world.clientId, (client) =>
        client.query(`update public.notifications set payload = '{"weeks":999}'::jsonb where id = $1`, [
          notification,
        ]),
      ),
    );
  });

  it('cannot change the type', async () => {
    await expectUnchanged('notifications', 'type', notification, () =>
      asUser(world.clientId, (client) =>
        client.query(`update public.notifications set type = 'PAYMENT_RECORDED' where id = $1`, [notification]),
      ),
    );
  });

  it('cannot redirect the deep link', async () => {
    await expectUnchanged('notifications', 'deep_link', notification, () =>
      asUser(world.clientId, (client) =>
        client.query(`update public.notifications set deep_link = '/finanzas' where id = $1`, [notification]),
      ),
    );
  });

  it('cannot invent an actor', async () => {
    await expectUnchanged('notifications', 'actor_user_id', notification, () =>
      asUser(world.clientId, (client) =>
        client.query('update public.notifications set actor_user_id = $2 where id = $1', [
          notification,
          world.ownerId,
        ]),
      ),
    );
  });

  it('cannot move it to somebody else', async () => {
    await expectUnchanged('notifications', 'user_id', notification, () =>
      asUser(world.clientId, (client) =>
        client.query('update public.notifications set user_id = $2 where id = $1', [notification, world.ownerId]),
      ),
    );
  });

  it('cannot backdate it', async () => {
    await expectUnchanged('notifications', 'created_at', notification, () =>
      asUser(world.clientId, (client) =>
        client.query(`update public.notifications set created_at = now() - interval '1 year' where id = $1`, [
          notification,
        ]),
      ),
    );
  });

  it('cannot touch a notification addressed to the OWNER', async () => {
    const theirs = await asService(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `insert into public.notifications (workspace_id, user_id, type)
         values ($1, $2, 'PAYMENT_RECORDED') returning id`,
        [world.workspaceId, world.ownerId],
      );
      return rows[0]!.id;
    });

    const updated = await asUser(world.clientId, async (client) => {
      const result = await client.query('update public.notifications set read_at = now() where id = $1', [theirs]);
      return result.rowCount;
    });
    expect(updated).toBe(0);
  });
});

describe('what the CLIENT may change on its own comment', () => {
  let world: World;
  let comment: string;
  let versionId: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');

    versionId = await asUser(world.ownerId, async (client) => {
      const { rows: periods } = await client.query<{ id: string }>(
        'select id from public.billing_periods order by starts_on limit 1',
      );
      const period = periods[0]!.id;

      const { rows: report } = await client.query<{ report_id: string }>(
        'select public.ensure_weekly_report($1) as report_id',
        [period],
      );
      const reportId = report[0]!.report_id;

      await client.query(
        `select public.save_weekly_report_draft($1, 1, 'Semana', $2::jsonb)`,
        [reportId, JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'Hecho' } }])],
      );
      const { rows: published } = await client.query<{ published: { version_id: string } }>(
        'select public.publish_weekly_report($1, null, null) as published',
        [reportId],
      );
      return published[0]!.published.version_id;
    });

    comment = await asUser(world.clientId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `insert into public.comments (workspace_id, subject_id, author_id, body)
         values ($1, $2, $3, 'Gracias') returning id`,
        [world.workspaceId, versionId, world.clientId],
      );
      return rows[0]!.id;
    });
  });

  it('edits its own text', async () => {
    await asUser(world.clientId, (client) =>
      client.query(`update public.comments set body = 'Gracias, revisado', edited_at = now() where id = $1`, [
        comment,
      ]),
    );

    const body = await asService(async (client) => {
      const { rows } = await client.query<{ body: string }>('select body from public.comments where id = $1', [
        comment,
      ]);
      return rows[0]!.body;
    });
    expect(body).toBe('Gracias, revisado');
  });

  it('cannot hand its comment to somebody else', async () => {
    await expectUnchanged('comments', 'author_id', comment, () =>
      asUser(world.clientId, (client) =>
        client.query('update public.comments set author_id = $2 where id = $1', [comment, world.ownerId]),
      ),
    );
  });

  it('cannot move it onto another week', async () => {
    await expectUnchanged('comments', 'subject_id', comment, () =>
      asUser(world.clientId, (client) =>
        client.query('update public.comments set subject_id = gen_random_uuid() where id = $1', [comment]),
      ),
    );
  });

  it('cannot backdate it', async () => {
    await expectUnchanged('comments', 'created_at', comment, () =>
      asUser(world.clientId, (client) =>
        client.query(`update public.comments set created_at = now() - interval '1 year' where id = $1`, [comment]),
      ),
    );
  });

  it('cannot move it to another workspace', async () => {
    await expectUnchanged('comments', 'workspace_id', comment, () =>
      asUser(world.clientId, (client) =>
        client.query('update public.comments set workspace_id = gen_random_uuid() where id = $1', [comment]),
      ),
    );
  });
});

describe('what the CLIENT may change on its own profile', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
  });

  it('changes its own display name', async () => {
    await asUser(world.clientId, (client) =>
      client.query(`update public.profiles set display_name = 'Cliente' where id = $1`, [world.clientId]),
    );

    const name = await asService(async (client) => {
      const { rows } = await client.query<{ display_name: string }>(
        'select display_name from public.profiles where id = $1',
        [world.clientId],
      );
      return rows[0]!.display_name;
    });
    expect(name).toBe('Cliente');
  });

  it('cannot backdate its own account', async () => {
    await expectUnchanged('profiles', 'created_at', world.clientId, () =>
      asUser(world.clientId, (client) =>
        client.query(`update public.profiles set created_at = now() - interval '5 years' where id = $1`, [
          world.clientId,
        ]),
      ),
    );
  });

  it('cannot rename the OWNER', async () => {
    const updated = await asUser(world.clientId, async (client) => {
      const result = await client.query(`update public.profiles set display_name = 'Yo' where id = $1`, [
        world.ownerId,
      ]);
      return result.rowCount;
    });
    expect(updated).toBe(0);
  });
});

describe('what the CLIENT may never touch about money', () => {
  let world: World;
  let paymentId: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-30');

    paymentId = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { payment_id: string } }>(
        'select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, null, null, null) as result',
        [world.agreementId, '2026-06-05T10:00:00Z', world.methods.paypal, world.accounts.paypal],
      );
      return rows[0]!.result.payment_id;
    });
  });

  // Since 0052 no session — CLIENT or OWNER — holds UPDATE on the money
  // tables at all: the refusal comes from the grant, before RLS is consulted.
  it('cannot change the amount of a payment', async () => {
    await expect(asUser(world.clientId, (client) => client.query('update public.payments set amount_minor = 1 where id = $1', [paymentId]))).rejects.toThrow(/permission denied/);
    await expect(asUser(world.ownerId, (client) => client.query('update public.payments set amount_minor = 1 where id = $1', [paymentId]))).rejects.toThrow(/permission denied/);
  });

  it('cannot change the method of a payment', async () => {
    await expect(asUser(world.clientId, (client) => client.query('update public.payments set payment_method_id = null where id = $1', [paymentId]))).rejects.toThrow(/permission denied/);
  });

  it('cannot move an allocation', async () => {
    await expect(asUser(world.clientId, (client) => client.query('update public.payment_allocations set amount_minor = 1 where payment_id = $1', [paymentId]))).rejects.toThrow(/permission denied/);
    await expect(asUser(world.ownerId, (client) => client.query('update public.payment_allocations set amount_minor = 1 where payment_id = $1', [paymentId]))).rejects.toThrow(/permission denied/);
  });

  it('cannot rewrite a confirmation snapshot', async () => {
    const request = await asUser(world.ownerId, async (client) => {
      const { rows } = await client.query<{ result: { request_id: string } }>(
        'select public.request_payment_confirmation($1, null, $2, 14) as result',
        [paymentId, 'z'.repeat(40)],
      );
      return rows[0]!.result.request_id;
    });

    await expectUnchanged('payment_confirmation_requests', 'statement_text', request, () =>
      asUser(world.clientId, (client) =>
        client.query(
          `update public.payment_confirmation_requests set statement_text = 'Otra cosa' where id = $1`,
          [request],
        ),
      ),
    );
  });

  it('cannot read the OWNER finances', async () => {
    const rows = await asUser(world.clientId, async (client) => {
      const result = await client.query('select id from public.finance_transactions');
      return result.rowCount;
    });
    expect(rows).toBe(0);
  });
});
