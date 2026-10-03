import 'server-only';

import { query, type Session } from '@/shared/auth';

export interface ActivityRow {
  id: string;
  event_type: string;
  entity_type: string;
  entity_id: string | null;
  summary: string | null;
  data: Record<string, unknown>;
  created_at: string;
  actor_type: 'USER' | 'SYSTEM';
  actor_name: string | null;
}

export interface ActivityPage {
  entries: ActivityRow[];
  nextCursor: string | null;
  eventTypes: string[];
}

const PAGE_SIZE = 40;

/**
 * Keyset pagination over the audit trail: years of history must not be loaded
 * to render one screen (§165, §274).
 */
export async function listActivity(
  session: Session,
  options: { cursor?: string; eventType?: string } = {},
): Promise<ActivityPage> {
  return query(session, async (db) => {
    const entries = await db.query<ActivityRow>(
      `select e.id, e.event_type, e.entity_type, e.entity_id, e.summary, e.data,
              e.created_at::text as created_at, e.actor_type::text as actor_type,
              p.display_name as actor_name
       from public.audit_events e
       left join public.profiles p on p.id = e.actor_user_id
       where e.workspace_id = $1
         and ($2::timestamptz is null or e.created_at < $2::timestamptz)
         and ($3::text is null or e.event_type = $3)
       order by e.created_at desc
       limit $4`,
      [session.workspaceId, options.cursor ?? null, options.eventType ?? null, PAGE_SIZE + 1],
    );

    const eventTypes = await db.query<{ event_type: string }>(
      `select event_type from public.audit_events
       where workspace_id = $1
       group by event_type
       order by count(*) desc
       limit 12`,
      [session.workspaceId],
    );

    const hasMore = entries.length > PAGE_SIZE;
    const page = hasMore ? entries.slice(0, PAGE_SIZE) : entries;

    return {
      entries: page,
      nextCursor: hasMore ? (page.at(-1)?.created_at ?? null) : null,
      eventTypes: eventTypes.map((row) => row.event_type),
    };
  });
}
