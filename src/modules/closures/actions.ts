'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { query } from '@/shared/auth';
import { isMonthKey, monthStart } from '@/shared/dates';
import { formAction } from '@/shared/validation';

const monthSchema = z.string().refine(isMonthKey, 'Mes no válido.');

export const closeMonthAction = formAction(
  { name: 'close_month', successMessage: 'Mes cerrado.' },
  z.object({ month: monthSchema, idempotencyKey: z.string().min(8).max(128) }),
  async (input, session) => {
    const result = await query(session, (db) =>
      db.rpc<{ closure_id: string }>('public.close_month', [
        session.workspaceId,
        monthStart(input.month),
        input.idempotencyKey,
      ]),
    );

    revalidatePath('/informes/cierre');
    revalidatePath('/informes');
    return result;
  },
);

export const reopenMonthAction = formAction(
  { name: 'reopen_month', successMessage: 'Mes reabierto.' },
  z.object({ month: monthSchema, reason: z.string().trim().max(500).optional() }),
  async (input, session) => {
    await query(session, (db) =>
      db.rpc('public.reopen_month', [session.workspaceId, monthStart(input.month), input.reason ?? null]),
    );

    revalidatePath('/informes/cierre');
    revalidatePath('/informes');
    return undefined;
  },
);
