'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { AppError } from '@/shared/errors';
import { formAction } from '@/shared/validation';
import { runScheduledBackup } from './scheduled-backup';

/** The weekly copy, now: the same job the Monday cron runs, started by the OWNER from Salud. */
export const backupNowAction = formAction(
  { name: 'backup_now', successMessage: 'Copia guardada.', allowedInReadOnly: true },
  z.object({}),
  async () => {
    const result = await runScheduledBackup(randomUUID().slice(0, 8));
    revalidatePath('/salud');
    if (!result.ok) throw new AppError('UNAVAILABLE', { message: `No se ha podido guardar la copia: ${result.error ?? 'error desconocido'}.` });
    return { size: result.size ?? 0 };
  },
);
