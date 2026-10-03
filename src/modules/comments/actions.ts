'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { query } from '@/shared/auth';
import { checkRateLimit, RATE_LIMITS } from '@/shared/rate-limit';
import { formAction, zReturnPath } from '@/shared/validation';
import { REACTION_EMOJIS } from './emojis';
import { TOGGLE_REACTION_SQL } from './reaction-sql';

/** Both roles may comment on content they can read; RLS enforces the rest. */
export const addCommentAction = formAction(
  { name: 'add_comment', role: 'MEMBER' },
  z.object({
    versionId: z.string().uuid(),
    periodId: z.string().uuid(),
    body: z.string().trim().min(1, 'Escribe un comentario.').max(4000),
    parentCommentId: z.string().uuid().optional(),
    returnPath: zReturnPath,
  }),
  async (input, session) => {
    await checkRateLimit(RATE_LIMITS.comment(session.userId));

    await query(session, (db) =>
      db.query(
        `insert into public.comments (workspace_id, subject_id, parent_comment_id, author_id, body)
         values ($1, $2, $3, $4, $5)`,
        [session.workspaceId, input.versionId, input.parentCommentId ?? null, session.userId, input.body],
      ),
    );

    revalidatePath(input.returnPath);
    return undefined;
  },
);

export const deleteCommentAction = formAction(
  { name: 'delete_comment', role: 'MEMBER' },
  z.object({
    commentId: z.string().uuid(),
    returnPath: zReturnPath,
  }),
  async (input, session) => {
    // Behind a function since 0048: an update as the user is refused by the
    // SELECT policy that hides deleted comments.
    await query(session, (db) => db.query('select public.delete_comment($1)', [input.commentId]));

    revalidatePath(input.returnPath);
    return undefined;
  },
);

export const toggleReactionAction = formAction(
  { name: 'toggle_reaction', role: 'MEMBER' },
  z.object({
    versionId: z.string().uuid(),
    emoji: z.enum(REACTION_EMOJIS),
    returnPath: zReturnPath,
  }),
  async (input, session) => {
    // One atomic statement: never a duplicate, never a 23505 (reaction-sql.ts).
    await query(session, (db) => db.query(TOGGLE_REACTION_SQL, [input.versionId, session.userId, input.emoji, session.workspaceId]));

    revalidatePath(input.returnPath);
    return undefined;
  },
);
