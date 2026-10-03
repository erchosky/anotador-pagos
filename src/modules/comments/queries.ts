import 'server-only';

import { query, type Session } from '@/shared/auth';

export interface CommentItem {
  id: string;
  body: string;
  author_id: string;
  author_name: string;
  parent_comment_id: string | null;
  created_at: string;
  edited_at: string | null;
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  reacted: boolean;
}

export async function listComments(session: Session, versionId: string): Promise<CommentItem[]> {
  return query(session, (db) =>
    db.query<CommentItem>(
      `select c.id, c.body, c.author_id, p.display_name as author_name,
              c.parent_comment_id, c.created_at::text as created_at, c.edited_at::text as edited_at
       from public.comments c
       join public.profiles p on p.id = c.author_id
       where c.subject_id = $1 and c.deleted_at is null
       order by c.created_at`,
      [versionId],
    ),
  );
}

export async function listReactions(session: Session, versionId: string): Promise<ReactionSummary[]> {
  return query(session, (db) =>
    db.query<ReactionSummary>(
      `select emoji, count(*)::int as count,
              bool_or(user_id = $2) as reacted
       from public.reactions
       where subject_id = $1
       group by emoji
       order by count desc`,
      [versionId, session.userId],
    ),
  );
}
