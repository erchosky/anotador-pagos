import 'server-only';

import { query, type Session } from '@/shared/auth';

export interface WorkspaceMember {
  user_id: string;
  display_name: string;
  username: string | null;
  email: string | null;
  role: 'OWNER' | 'CLIENT';
  status: 'ACTIVE' | 'REVOKED';
  created_at: string;
  is_self: boolean;
}

/**
 * The people who use this app. There are two of them and there is no way to add
 * a third from the interface: accounts are created administratively
 * (PRODUCT_SPEC §2).
 */
export async function listMembers(session: Session): Promise<WorkspaceMember[]> {
  return query(session, (db) =>
    db.query<WorkspaceMember>(
      `select m.user_id, m.display_name, p.username::text as username, m.email,
              m.role::text as role, m.status::text as status,
              m.created_at::text as created_at, m.is_self
         from public.workspace_members($1) m
         join public.profiles p on p.id = m.user_id`,
      [session.workspaceId],
    ),
  );
}
