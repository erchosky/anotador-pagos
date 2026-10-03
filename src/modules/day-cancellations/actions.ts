'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { z } from 'zod';
import { pushRecentNotifications } from '@/modules/push/send';
import { query, requireOwner, requireSession } from '@/shared/auth';
import { isDateOnly } from '@/shared/dates';
import { AppError } from '@/shared/errors';
import { logger } from '@/shared/logging';
import { checkRateLimit, RATE_LIMITS } from '@/shared/rate-limit';
import { validateUpload } from '@/shared/storage/file-type';
import { signaturePath } from '@/shared/storage/paths';
import { discardUpload, storeUpload } from '@/shared/storage/upload-tickets';
import { formAction, READ_ONLY_MESSAGE, zDateOnly, type ActionState } from '@/shared/validation';
import { DAY_CANCELLATION_EXPIRY_DAYS } from './status';

/** Every screen that shows what an installment owes, on both sides. */
function refresh(id?: string): void {
  for (const path of ['/dias-cancelados', '/panel', '/semanas', '/calendario', '/informes', '/pagos',
    '/cliente', '/cliente/semanas', '/cliente/calendario', '/cliente/pagos']) {
    revalidatePath(path);
  }
  revalidatePath('/semanas/[periodId]', 'page');
  revalidatePath('/cliente/semanas/[periodId]', 'page');
  if (id) {
    revalidatePath(`/dias-cancelados/${id}`);
    revalidatePath(`/cliente/dias-cancelados/${id}`);
  }
}

export interface DayCancellationPlanLine {
  billing_period_id: string;
  starts_on: string;
  ends_on: string;
  days_from: string;
  days_to: string;
  days: number;
  period_days: number;
  amount_due_minor: number;
  cancelled_minor: number;
  allocated_minor: number;
  historical_minor: number;
  available_minor: number;
  suggested_minor: number;
}

export type DayCancellationPreview =
  | { ok: true; days: number; lines: DayCancellationPlanLine[]; suggested_minor: number }
  | { ok: false; message: string };

/**
 * Which installments some days touch and what the database suggests taking
 * off each. Read-only: the form calls it as the dates change.
 */
export async function previewDayCancellation(
  agreementId: string,
  startsOn: string,
  endsOn: string,
): Promise<DayCancellationPreview> {
  try {
    const session = await requireOwner();
    if (!isDateOnly(startsOn) || !isDateOnly(endsOn)) return { ok: false, message: 'Elige las dos fechas.' };
    const plan = await query(session, (db) =>
      db.rpc<{ days: number; lines: DayCancellationPlanLine[]; suggested_minor: number }>(
        'public.day_cancellation_preview',
        [agreementId, startsOn, endsOn],
      ),
    );
    return { ok: true, ...plan };
  } catch (error) {
    return { ok: false, message: AppError.from(error).message };
  }
}

const linesSchema = z.string().transform((value, ctx) => {
  try {
    const parsed = z
      .array(z.object({ billing_period_id: z.string().uuid(), amount_minor: z.number().int().min(0) }))
      .safeParse(JSON.parse(value));
    if (!parsed.success) throw new Error('invalid');
    return parsed.data;
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Los importes no son válidos.' });
    return z.NEVER;
  }
});

export const requestDayCancellationAction = formAction(
  { name: 'request_day_cancellation' },
  z
    .object({
      agreementId: z.string().uuid(),
      startsOn: zDateOnly,
      endsOn: zDateOnly,
      reason: z.string().trim().min(1, 'Escribe el motivo: es lo que verá el cliente.').max(280),
      lines: linesSchema,
    })
    .refine((data) => data.startsOn <= data.endsOn, {
      message: 'El último día no puede ser anterior al primero.',
      path: ['endsOn'],
    }),
  async (input, session) => {
    const result = await query(session, (db) =>
      db.rpc<{ cancellation_id: string; amount_minor: number }>('public.request_day_cancellation', [
        input.agreementId,
        input.startsOn,
        input.endsOn,
        input.reason,
        JSON.stringify(input.lines.filter((line) => line.amount_minor > 0)),
        DAY_CANCELLATION_EXPIRY_DAYS,
      ]),
    );
    refresh(result.cancellation_id);
    after(() => pushRecentNotifications({ entityType: 'day_cancellation', entityId: result.cancellation_id }));
    return result;
  },
);

export const withdrawDayCancellationAction = formAction(
  { name: 'withdraw_day_cancellation', successMessage: 'Ticket retirado.' },
  z.object({ id: z.string().uuid(), reason: z.string().trim().max(500).optional() }),
  async (input, session) => {
    await query(session, (db) => db.rpc('public.withdraw_day_cancellation', [input.id, input.reason || null]));
    refresh(input.id);
    return undefined;
  },
);

export const annulDayCancellationAction = formAction(
  { name: 'annul_day_cancellation', successMessage: 'Días cancelados anulados.' },
  z.object({ id: z.string().uuid(), reason: z.string().trim().min(1, 'Escribe por qué se anula.').max(500) }),
  async (input, session) => {
    await query(session, (db) => db.rpc('public.annul_day_cancellation', [input.id, input.reason]));
    refresh(input.id);
    after(() => pushRecentNotifications({ entityType: 'day_cancellation', entityId: input.id }));
    return undefined;
  },
);

const MAX_SIGNATURE_BYTES = 512 * 1024;

/**
 * The CLIENT signs a ticket of days not charged. The same path as a payment
 * confirmation: the signature lands in storage with an upload ticket, and the
 * database consumes it and lowers the installments in one transaction; if
 * that transaction fails the object is removed. Identity comes from the
 * session, never from the form.
 */
export async function confirmDayCancellationAction(
  _previous: ActionState<{ id: string }>,
  formData: FormData,
): Promise<ActionState<{ id: string }>> {
  try {
    const session = await requireSession();
    if (session.role !== 'CLIENT') {
      return { status: 'error', message: 'Solo la persona a la que va dirigido puede firmar este ticket.' };
    }
    if (session.mode !== 'NORMAL') {
      return { status: 'error', message: READ_ONLY_MESSAGE };
    }

    const id = formData.get('id');
    const accepted = formData.get('accepted');
    const signature = formData.get('signature');

    if (typeof id !== 'string' || !z.string().uuid().safeParse(id).success) {
      return { status: 'error', message: 'No hemos encontrado ese ticket.' };
    }
    if (accepted !== 'on' && accepted !== 'true') {
      return { status: 'error', message: 'Marca la casilla para confirmar que estás de acuerdo.' };
    }
    if (!(signature instanceof File) || signature.size === 0) {
      return { status: 'error', message: 'Falta la firma. Dibújala antes de confirmar.' };
    }
    if (signature.size > MAX_SIGNATURE_BYTES) {
      return { status: 'error', message: 'La firma es demasiado grande. Vuelve a dibujarla.' };
    }

    await checkRateLimit(RATE_LIMITS.upload(session.userId));

    const bytes = new Uint8Array(await signature.arrayBuffer());
    const validation = validateUpload({ bytes, declaredMime: 'image/png', filename: 'firma.png', maxBytes: MAX_SIGNATURE_BYTES });
    if (!validation.ok) {
      return { status: 'error', message: 'No hemos podido guardar la firma. Vuelve a dibujarla.' };
    }

    const upload = await storeUpload({
      workspaceId: session.workspaceId,
      userId: session.userId,
      purpose: 'SIGNATURE',
      path: signaturePath(session.workspaceId, randomUUID(), randomUUID()),
      bytes,
      mimeType: 'image/png',
    });

    try {
      await query(session, (db) => db.rpc('public.confirm_day_cancellation', [id, upload.ticketId]));
    } catch (error) {
      await discardUpload(upload);
      throw error;
    }

    try {
      refresh(id);
    } catch (error) {
      logger.error({ event: 'action.confirm_day_cancellation.revalidate', error, context: { id } });
    }
    after(() => pushRecentNotifications({ entityType: 'day_cancellation', entityId: id }));
    return { status: 'success', data: { id } };
  } catch (error) {
    const appError = AppError.from(error);
    logger.error({ event: 'action.confirm_day_cancellation', result: 'error', code: appError.code, error: appError });
    return { status: 'error', message: appError.message };
  }
}
