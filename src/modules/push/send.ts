import 'server-only';

import webPush from 'web-push';
import { withServiceRole } from '@/shared/database';
import { serverEnv } from '@/shared/env';
import { logger } from '@/shared/logging';
import { buildPushPayload, isPushable, shouldPush, type PushContext } from './payload';

/**
 * Best-effort delivery (Feature B). Runs after the Server Action's transaction
 * has committed: a push that fails changes nothing, and a push that succeeds
 * adds nothing the inbox does not already hold. Without VAPID keys it is a
 * no-op.
 *
 * Two ways in. `pushRecentNotifications` follows a Server Action, filtered by
 * the entity it touched. `pushPendingNotifications` carries what pg_cron
 * writes, which has no action to hang off: it claims its rows by stamping
 * `pushed_at` in the same statement that selects them, so a retried — or
 * concurrent — run cannot make the same phone buzz twice.
 */

let configured = false;
function client(): typeof webPush | null {
  const env = serverEnv();
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return null;
  if (!configured) {
    webPush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    configured = true;
  }
  return webPush;
}

interface PendingNotification {
  id: string;
  user_id: string;
  type: string;
  deep_link: string | null;
}

interface ContextRow {
  id: string;
  type: string;
  deep_link: string | null;
  payload: Record<string, unknown> | null;
  role: string | null;
  client_name: string | null;
  period_amount_minor: string | number | null;
}

/**
 * What the copy needs beyond the row itself (0064): who reads it, the
 * CLIENT's name for the OWNER's side — the actor when the CLIENT did
 * something, the installment's CLIENT when the calendar did — and, for a newly
 * published installment, its amount.
 */
export async function loadPushContext(notification: Pick<PendingNotification, 'id'>): Promise<PushContext | null> {
  const row = await withServiceRole((db) =>
    db.one<ContextRow>(
      `select n.id, n.type::text as type, n.deep_link, n.payload,
              m.role::text as role,
              coalesce(actor.display_name, client.display_name) as client_name,
              bp.amount_due_minor as period_amount_minor
         from public.notifications n
         left join public.memberships m on m.workspace_id = n.workspace_id and m.user_id = n.user_id
         left join public.profiles actor on actor.id = n.actor_user_id and n.actor_user_id <> n.user_id
         left join public.profiles client on client.id::text = n.payload ->> 'client_user_id'
         left join public.weekly_report_versions v on n.entity_type = 'weekly_report_version' and v.id = n.entity_id
         left join public.weekly_reports wr on wr.id = v.report_id
         left join public.billing_periods bp on bp.id = wr.billing_period_id
        where n.id = $1`,
      [notification.id],
    ),
  );
  if (!row) return null;
  const amount = row.period_amount_minor === null ? null : Number(row.period_amount_minor);
  return {
    id: row.id,
    type: row.type,
    deepLink: row.deep_link,
    payload: row.payload ?? {},
    role: row.role === 'OWNER' || row.role === 'CLIENT' ? row.role : null,
    clientName: row.client_name,
    periodAmountMinor: amount !== null && Number.isSafeInteger(amount) ? amount : null,
  };
}

interface Subscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Pushes the notifications a Server Action just caused: those created in the
 * last minute for the entity it touched. Called fire-and-forget after commit.
 */
export async function pushRecentNotifications(filter: { entityType: string; entityId: string }): Promise<void> {
  const sender = client();
  if (!sender) return;

  try {
    const pending = await withServiceRole((db) =>
      db.query<PendingNotification>(
        `select id, user_id, type::text as type, deep_link
           from public.notifications
          where entity_type = $1 and entity_id = $2
            and created_at > now() - interval '1 minute'
            and read_at is null`,
        [filter.entityType, filter.entityId],
      ),
    );

    for (const notification of pending) {
      if (!isPushable(notification.type)) continue;
      await deliver(sender, notification);
    }
  } catch (error) {
    logger.error({ event: 'push.dispatch_failed', error, context: filter });
  }
}

/** One notification, to every live subscription of the person who will read it. */
async function deliver(sender: typeof webPush, notification: PendingNotification): Promise<void> {
  if (!isPushable(notification.type)) return;
  const context = await loadPushContext(notification);
  if (!context || !shouldPush(context)) return;

  const { subscriptions, unread } = await withServiceRole(async (db) => ({
    subscriptions: await db.query<Subscription>(
      `select id, endpoint, p256dh, auth from public.push_subscriptions
        where user_id = $1 and disabled_at is null`,
      [notification.user_id],
    ),
    // The number the app icon shows when the push lands with the app closed.
    unread: (
      await db.one<{ n: number }>('select count(*)::int as n from public.notifications where user_id = $1 and read_at is null', [
        notification.user_id,
      ])
    )?.n,
  }));
  if (subscriptions.length === 0) return;
  const payload = JSON.stringify(buildPushPayload(context, unread));

  for (const subscription of subscriptions) {
    try {
      await sender.sendNotification(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        payload,
        { TTL: 60 * 60 * 24, urgency: 'normal' },
      );
      await withServiceRole((db) =>
        db.query('update public.push_subscriptions set last_success_at = now(), failed_count = 0 where id = $1', [subscription.id]),
      );
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      // 404/410: the browser dropped the subscription. Anything else: count it and give up after a while.
      const gone = status === 404 || status === 410;
      await withServiceRole((db) =>
        db.query(
          `update public.push_subscriptions
              set failed_count = failed_count + 1,
                  disabled_at = case when $2 or failed_count + 1 >= 5 then now() else disabled_at end
            where id = $1`,
          [subscription.id, gone],
        ),
      );
      logger.warn({ event: 'push.failed', error, context: { subscriptionId: subscription.id, status } });
    }
  }
}

/**
 * Pushes what pg_cron wrote: the payment day, the reminders around it and
 * the overdue installment, to whichever side each is for.
 *
 * Returns how many rows it claimed, which is what the cron route reports.
 */
export async function pushPendingNotifications(types: readonly string[]): Promise<number> {
  const sender = client();
  if (!sender) return 0;

  try {
    const claimed = await withServiceRole((db) =>
      db.query<PendingNotification>('select * from public.claim_notifications_to_push($1)', [types]),
    );
    for (const notification of claimed) await deliver(sender, notification);
    return claimed.length;
  } catch (error) {
    logger.error({ event: 'push.pending_failed', error });
    return 0;
  }
}
