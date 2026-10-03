import 'server-only';

import { query, type Session } from '@/shared/auth';

export interface NotificationItem {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  deep_link: string | null;
  read_at: string | null;
  created_at: string;
  actor_name: string | null;
  actor_type: 'USER' | 'SYSTEM';
}

export async function listNotifications(session: Session, limit = 50): Promise<NotificationItem[]> {
  return query(session, (db) =>
    db.query<NotificationItem>(
      `select n.id, n.type::text as type, n.payload, n.deep_link,
              n.read_at::text as read_at, n.created_at::text as created_at,
              n.actor_type::text as actor_type, p.display_name as actor_name
       from public.notifications n
       left join public.profiles p on p.id = n.actor_user_id
       where n.user_id = $1
       order by n.created_at desc
       limit $2`,
      [session.userId, limit],
    ),
  );
}
