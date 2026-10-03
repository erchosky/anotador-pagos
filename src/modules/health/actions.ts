'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { query } from '@/shared/auth';
import { formAction } from '@/shared/validation';

/**
 * The OWNER switches the installation between NORMAL, READ_ONLY and
 * MAINTENANCE (0048). Allowed while read-only by definition: it is the way
 * back. The database refuses every other user write until NORMAL returns.
 */
export const setOperationalModeAction = formAction(
  { name: 'set_operational_mode', allowedInReadOnly: true, successMessage: 'Modo actualizado.' },
  z.object({
    mode: z.enum(['NORMAL', 'READ_ONLY', 'MAINTENANCE']),
    reason: z.string().trim().max(280).optional(),
  }),
  async (input, session) => {
    await query(session, (db) => db.rpc('public.set_operational_mode', [input.mode, input.reason ?? null]));
    revalidatePath('/', 'layout');
    return { mode: input.mode };
  },
);
