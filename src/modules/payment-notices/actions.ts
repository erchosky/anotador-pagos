'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { z } from 'zod';
import { pushRecentNotifications } from '@/modules/push/send';
import { MAX_UPLOAD_BYTES } from '@/modules/attachments/image-processing';
import { query, requireSession } from '@/shared/auth';
import { isDateOnly } from '@/shared/dates';
import { AppError } from '@/shared/errors';
import { logger } from '@/shared/logging';
import { checkRateLimit, RATE_LIMITS } from '@/shared/rate-limit';
import { detectFileType } from '@/shared/storage/file-type';
import { attachmentPath } from '@/shared/storage/paths';
import { discardUpload, storeUpload } from '@/shared/storage/upload-tickets';
import { formAction, READ_ONLY_MESSAGE, type ActionState } from '@/shared/validation';

function refresh(): void {
  for (const path of ['/panel', '/pagos', '/pagos/nuevo', '/cliente', '/cliente/pagos', '/cliente/pagos/avisar']) revalidatePath(path);
}

/**
 * The CLIENT says they have paid (0060). The optional screenshot lands in
 * storage first with an upload ticket; the database consumes it and writes
 * the notice in one transaction, and removes nothing if that fails except
 * the object we just stored. No money moves: the OWNER records the payment.
 */
export async function submitPaymentNoticeAction(
  _previous: ActionState<{ id: string }>,
  formData: FormData,
): Promise<ActionState<{ id: string }>> {
  try {
    const session = await requireSession();
    if (session.role !== 'CLIENT') return { status: 'error', message: 'Solo el cliente avisa de sus pagos.' };
    if (session.mode !== 'NORMAL') {
      return { status: 'error', message: READ_ONLY_MESSAGE };
    }

    const amountMinor = Number(formData.get('amountMinor'));
    const paidOn = String(formData.get('paidOn') ?? '');
    const methodId = String(formData.get('paymentMethodId') ?? '');
    const note = String(formData.get('note') ?? '').trim();
    const proof = formData.get('proof');

    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return { status: 'error', message: 'Escribe el importe que has pagado.', fieldErrors: { amount: 'Importe no válido.' } };
    if (!isDateOnly(paidOn)) return { status: 'error', message: 'Elige el día en que pagaste.', fieldErrors: { paidOn: 'Fecha no válida.' } };
    if (methodId && !z.string().uuid().safeParse(methodId).success) return { status: 'error', message: 'El método no es válido.' };
    if (note.length > 280) return { status: 'error', message: 'La nota no puede pasar de 280 caracteres.' };

    let upload: Awaited<ReturnType<typeof storeUpload>> | null = null;
    if (proof instanceof File && proof.size > 0) {
      if (proof.size > MAX_UPLOAD_BYTES) return { status: 'error', message: 'La captura es demasiado grande.' };
      await checkRateLimit(RATE_LIMITS.upload(session.userId));
      const bytes = new Uint8Array(await proof.arrayBuffer());
      const type = detectFileType(bytes);
      if (!type) return { status: 'error', message: 'La captura tiene que ser una imagen (PNG, JPEG o WEBP) o un PDF.' };
      upload = await storeUpload({
        workspaceId: session.workspaceId,
        userId: session.userId,
        purpose: 'PAYMENT_PROOF',
        path: attachmentPath(session.workspaceId, 'avisos', randomUUID(), type.extension),
        bytes,
        mimeType: type.mime,
      });
    }

    let id: string;
    try {
      const result = await query(session, (db) =>
        db.rpc<{ notice_id: string }>('public.submit_payment_notice', [amountMinor, paidOn, methodId || null, note || null, upload?.ticketId ?? null]),
      );
      id = result.notice_id;
    } catch (error) {
      if (upload) await discardUpload(upload);
      throw error;
    }

    refresh();
    after(() => pushRecentNotifications({ entityType: 'payment_notice', entityId: id }));
    return { status: 'success', data: { id } };
  } catch (error) {
    const appError = AppError.from(error);
    logger.error({ event: 'action.submit_payment_notice', result: 'error', code: appError.code, error: appError });
    return { status: 'error', message: appError.message };
  }
}

export const dismissPaymentNoticeAction = formAction(
  { name: 'dismiss_payment_notice', successMessage: 'Aviso descartado.' },
  z.object({ id: z.string().uuid(), reason: z.string().trim().min(1, 'Escribe el motivo: lo verá el cliente.').max(280) }),
  async (input, session) => {
    await query(session, (db) => db.rpc('public.dismiss_payment_notice', [input.id, input.reason]));
    refresh();
    after(() => pushRecentNotifications({ entityType: 'payment_notice', entityId: input.id }));
    return undefined;
  },
);
