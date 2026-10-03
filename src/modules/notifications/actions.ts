'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { query } from '@/shared/auth';
import { formAction, zReturnPath } from '@/shared/validation';

/** A notification belongs to its recipient; RLS scopes both of these to them. */
export const markNotificationReadAction = formAction(
  { name: 'mark_notification_read', role: 'MEMBER' },
  z.object({
    notificationId: z.string().uuid(),
    returnPath: zReturnPath,
  }),
  async (input, session) => {
    await query(session, (db) =>
      db.query(
        `update public.notifications set read_at = now()
         where id = $1 and user_id = $2 and read_at is null`,
        [input.notificationId, session.userId],
      ),
    );

    revalidatePath(input.returnPath);
    revalidatePath('/', 'layout');
    return undefined;
  },
);

export const markAllNotificationsReadAction = formAction(
  { name: 'mark_all_notifications_read', role: 'MEMBER', successMessage: 'Todo marcado como leído.' },
  z.object({ returnPath: zReturnPath }),
  async (input, session) => {
    await query(session, (db) =>
      db.query('update public.notifications set read_at = now() where user_id = $1 and read_at is null', [
        session.userId,
      ]),
    );

    revalidatePath(input.returnPath);
    revalidatePath('/', 'layout');
    return undefined;
  },
);
