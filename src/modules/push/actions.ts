'use server';

import { z } from 'zod';
import { query } from '@/shared/auth';
import { serverEnv } from '@/shared/env';
import { formAction } from '@/shared/validation';

/** The browser's subscription, saved for this person. Allowed while READ_ONLY: a device is not content. */
export const savePushSubscriptionAction = formAction(
  { name: 'save_push_subscription', role: 'MEMBER', allowedInReadOnly: true, successMessage: 'Avisos activados en este dispositivo.' },
  z.object({
    endpoint: z.string().url().max(2048),
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(512),
    userAgent: z.string().max(300).optional(),
  }),
  async (input, session) => {
    // Through a function (0050): the endpoint is the browser's, and the row
    // must move to whoever is signed in on it — an upsert the table's own RLS
    // (each person sees their own rows) would refuse.
    await query(session, (db) =>
      db.rpc('public.register_push_subscription', [input.endpoint, input.p256dh, input.auth, input.userAgent ?? null]),
    );
    return undefined;
  },
);

export const removePushSubscriptionAction = formAction(
  { name: 'remove_push_subscription', role: 'MEMBER', allowedInReadOnly: true, successMessage: 'Avisos desactivados en este dispositivo.' },
  z.object({ endpoint: z.string().url().max(2048) }),
  async (input, session) => {
    await query(session, (db) => db.rpc('public.remove_push_subscription', [input.endpoint]));
    return undefined;
  },
);

/** The public VAPID key, or null when push is not configured on this installation. */
export async function pushPublicKey(): Promise<string | null> {
  const env = serverEnv();
  return env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT ? env.VAPID_PUBLIC_KEY : null;
}
