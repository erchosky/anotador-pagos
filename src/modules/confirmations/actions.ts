'use server';

import { randomBytes, randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { pushRecentNotifications } from '@/modules/push/send';
import { z } from 'zod';
import { AppError } from '@/shared/errors';
import { query, requireSession } from '@/shared/auth';
import { signaturePath } from '@/shared/storage/paths';
import { discardUpload, storeUpload } from '@/shared/storage/upload-tickets';
import { validateUpload } from '@/shared/storage/file-type';
import { checkRateLimit, RATE_LIMITS } from '@/shared/rate-limit';
import { formAction, READ_ONLY_MESSAGE, type ActionState } from '@/shared/validation';
import { logger } from '@/shared/logging';

/** Big enough that guessing is not a strategy; the link identifies, it does not authorise. */
function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export const requestConfirmationAction = formAction(
  { name: 'request_payment_confirmation' },
  z.object({
    paymentId: z.string().uuid(),
    periodIds: z
      .string()
      .optional()
      .transform((value) => {
        if (!value) return null;
        const ids = value.split(',').filter(Boolean);
        return ids.length > 0 ? ids : null;
      }),
    expiresInDays: z.coerce.number().int().min(1).max(60).default(14),
  }),
  async (input, session) => {
    const token = newToken();

    const result = await query(session, (db) =>
      db.rpc<{ request_id: string; weeks: number; allocated_minor: number }>(
        'public.request_payment_confirmation',
        [input.paymentId, input.periodIds, token, input.expiresInDays],
      ),
    );

    revalidatePath(`/pagos/${input.paymentId}`);
    revalidatePath('/pagos');
    after(() => pushRecentNotifications({ entityType: 'payment_confirmation_request', entityId: result.request_id }));

    // The plain token is returned exactly once, to be copied and sent by hand.
    return { ...result, token };
  },
);

export const revokeConfirmationAction = formAction(
  { name: 'revoke_payment_confirmation', successMessage: 'Solicitud revocada.' },
  z.object({
    requestId: z.string().uuid(),
    paymentId: z.string().uuid(),
    reason: z.string().trim().max(500).optional(),
  }),
  async (input, session) => {
    await query(session, (db) =>
      db.rpc('public.revoke_payment_confirmation', [input.requestId, input.reason ?? null]),
    );

    revalidatePath(`/pagos/${input.paymentId}`);
    return undefined;
  },
);

const MAX_SIGNATURE_BYTES = 512 * 1024;

interface ConfirmationOutcome {
  confirmation_id: string;
  payment_id?: string;
}

/**
 * Records the CLIENT's acknowledgement of a payment the OWNER already
 * registered. The signature is evidence: it creates no payment and changes no
 * debt. The one thing it may add is the voluntary extra the CLIENT chose,
 * which the database books together with the signature (0054): the amount
 * signed is always the amount recorded.
 *
 * The signature lands in storage first, with an upload ticket that says the
 * server measured it; the database function consumes the ticket and writes
 * the row in one transaction (0048). If that transaction fails the object is
 * removed. Once it has committed the signature is evidence and is never
 * touched again by this code (AUDIT B-3). Identity comes from the session,
 * never from the form (§37).
 */
export async function confirmPaymentAction(
  _previous: ActionState<ConfirmationOutcome>,
  formData: FormData,
): Promise<ActionState<ConfirmationOutcome>> {
  try {
    const session = await requireSession();

    if (session.role !== 'CLIENT') {
      return {
        status: 'error',
        message: 'Solo la persona a la que se envió este enlace puede confirmarlo.',
      };
    }
    // Refused before the signature is stored, like the other CLIENT signatures.
    if (session.mode !== 'NORMAL') return { status: 'error', message: READ_ONLY_MESSAGE };

    // Two ways in, one signature path. The link carries a token; the CLIENT's
    // own Pagos screen carries the payment. Identity was always the real check.
    const token = formData.get('token');
    const paymentId = formData.get('paymentId');
    const accepted = formData.get('accepted');
    const signature = formData.get('signature');
    const extraRaw = formData.get('extraMinor');

    const byToken = typeof token === 'string' && token.length >= 32;
    const byPayment = typeof paymentId === 'string' && paymentId.length === 36;

    if (!byToken && !byPayment) {
      return { status: 'error', message: 'Este enlace de confirmación no es válido.' };
    }
    if (accepted !== 'on' && accepted !== 'true') {
      return { status: 'error', message: 'Marca la casilla para confirmar que los datos son correctos.' };
    }
    if (!(signature instanceof File) || signature.size === 0) {
      return { status: 'error', message: 'Falta la firma. Dibújala antes de confirmar.' };
    }
    // The voluntary extra, in minor units: an integer, never negative. The
    // database bounds it by the workspace's ceiling and books it with the
    // signature; nothing here decides money.
    const extraMinor = extraRaw === null || extraRaw === '' ? 0 : Number(extraRaw);
    if (!Number.isInteger(extraMinor) || extraMinor < 0 || extraMinor > 10_000_000) {
      return { status: 'error', message: 'El extra no es válido.' };
    }
    // Refused before any byte is read into memory.
    if (signature.size > MAX_SIGNATURE_BYTES) {
      return { status: 'error', message: 'La firma es demasiado grande. Vuelve a dibujarla.' };
    }

    await checkRateLimit(RATE_LIMITS.upload(session.userId));

    const bytes = new Uint8Array(await signature.arrayBuffer());
    const validation = validateUpload({
      bytes,
      declaredMime: 'image/png',
      filename: 'firma.png',
      maxBytes: MAX_SIGNATURE_BYTES,
    });

    if (!validation.ok) {
      return { status: 'error', message: 'No hemos podido guardar la firma. Vuelve a dibujarla.' };
    }

    const signatureUpload = await storeUpload({
      workspaceId: session.workspaceId,
      userId: session.userId,
      purpose: 'SIGNATURE',
      path: signaturePath(session.workspaceId, randomUUID(), randomUUID()),
      bytes,
      mimeType: 'image/png',
    });

    // PRE-COMMIT: the only window in which removing the object is right.
    let result: { confirmation_id: string; payment_id: string };
    try {
      result = await query(session, (db) =>
        byToken
          ? db.rpc<{ confirmation_id: string; payment_id: string }>('public.confirm_payment_request', [
              token,
              signatureUpload.ticketId,
              extraMinor,
            ])
          : db.rpc<{ confirmation_id: string; payment_id: string }>('public.confirm_payment_for_payment', [
              paymentId,
              signatureUpload.ticketId,
              extraMinor,
            ]),
      );
    } catch (error) {
      await discardUpload(signatureUpload);
      throw error;
    }

    // POST-COMMIT: from here on a failure is reported, never compensated.
    try {
      revalidatePath('/cliente');
      revalidatePath('/cliente/pagos');
      revalidatePath('/cliente/calendario');
      revalidatePath(`/cliente/pagos/${result.payment_id}`);
      revalidatePath('/panel');
      revalidatePath('/pagos');
      revalidatePath('/calendario');
      revalidatePath(`/pagos/${result.payment_id}`);
    } catch (error) {
      logger.error({ event: 'action.confirm_payment.revalidate', error, context: { confirmationId: result.confirmation_id } });
    }
    after(() => pushRecentNotifications({ entityType: 'payment_confirmation', entityId: result.confirmation_id }));
    return { status: 'success', data: { confirmation_id: result.confirmation_id, payment_id: result.payment_id } };
  } catch (error) {
    const appError = AppError.from(error);
    logger.error({ event: 'action.confirm_payment', result: 'error', code: appError.code, error: appError });
    return { status: 'error', message: appError.message };
  }
}

/**
 * The link has expired and the CLIENT asks for another. Nothing is minted
 * here: the OWNER is notified once and decides (Phase 26).
 */
export const requestNewLinkAction = formAction(
  { name: 'request_new_confirmation_link', role: 'MEMBER', successMessage: 'Aviso enviado.' },
  z.object({ token: z.string().min(32).max(200) }),
  async (input, session) => {
    await query(session, (db) => db.rpc('public.request_new_confirmation_link', [input.token]));
    revalidatePath(`/cliente/confirmar/${input.token}`);
    return undefined;
  },
);
