'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { AppError } from '@/shared/errors';
import { query, requireOwner } from '@/shared/auth';
import { checkRateLimit, RATE_LIMITS } from '@/shared/rate-limit';
import { attachmentPath, thumbnailPath } from '@/shared/storage/paths';
import { discardUpload, storeUpload, type StoredUpload } from '@/shared/storage/upload-tickets';
import { safeFilename, validateUpload } from '@/shared/storage/file-type';
import { formAction, zReturnPath, type ActionState } from '@/shared/validation';
import { logger } from '@/shared/logging';
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MEGABYTES } from './image-processing';

export interface UploadedAttachment {
  attachment_id: string;
  version_id: string;
  filename: string;
  mime_type: string;
  kind: 'IMAGE' | 'DOCUMENT';
}

const MAX_THUMBNAIL_BYTES = 1024 * 1024;

/**
 * Uploads a file and registers it.
 *
 * The bytes are validated and stored first, with an upload ticket that says
 * so; `register_attachment` then consumes the ticket in the same transaction
 * as the row (0048). If the row fails the object is removed at once, and
 * anything that still slips through is caught by the cleanup job
 * (STORAGE_POLICY.md §Lifecycle).
 */
export async function uploadAttachmentAction(
  _previous: ActionState<UploadedAttachment>,
  formData: FormData,
): Promise<ActionState<UploadedAttachment>> {
  try {
    const session = await requireOwner();
    await checkRateLimit(RATE_LIMITS.upload(session.userId));

    const file = formData.get('file');
    const thumbnail = formData.get('thumbnail');

    if (!(file instanceof File)) {
      return { status: 'error', message: 'No hemos recibido ningún archivo.' };
    }
    // Refused before a single byte is read into memory.
    if (file.size === 0) {
      return { status: 'error', message: 'El archivo está vacío.' };
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return { status: 'error', message: `El archivo supera el máximo de ${MAX_UPLOAD_MEGABYTES} MB.` };
    }
    if (thumbnail instanceof File && thumbnail.size > MAX_THUMBNAIL_BYTES) {
      return { status: 'error', message: 'La miniatura es demasiado grande.' };
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const validation = validateUpload({
      bytes,
      declaredMime: file.type,
      filename: file.name,
      maxBytes: MAX_UPLOAD_BYTES,
    });

    if (!validation.ok || !validation.type) {
      return { status: 'error', message: validation.error ?? 'Archivo no válido.' };
    }

    const width = Number(formData.get('width')) || null;
    const height = Number(formData.get('height')) || null;

    // Unguessable path; the original name is metadata only (§121).
    const folder = randomUUID();
    const objectId = randomUUID();
    const upload = await storeUpload({
      workspaceId: session.workspaceId,
      userId: session.userId,
      purpose: 'ATTACHMENT',
      path: attachmentPath(session.workspaceId, folder, objectId, validation.type.extension),
      bytes,
      mimeType: validation.type.mime,
      width,
      height,
    });

    let thumbnailUpload: StoredUpload | null = null;
    if (thumbnail instanceof File && thumbnail.size > 0 && validation.type.kind === 'IMAGE') {
      const thumbnailBytes = new Uint8Array(await thumbnail.arrayBuffer());
      const thumbnailCheck = validateUpload({
        bytes: thumbnailBytes,
        declaredMime: thumbnail.type,
        filename: `thumb.${thumbnail.type === 'image/webp' ? 'webp' : thumbnail.type === 'image/png' ? 'png' : 'jpg'}`,
        maxBytes: MAX_THUMBNAIL_BYTES,
      });
      if (thumbnailCheck.ok && thumbnailCheck.type) {
        thumbnailUpload = await storeUpload({
          workspaceId: session.workspaceId,
          userId: session.userId,
          purpose: 'THUMBNAIL',
          path: thumbnailPath(session.workspaceId, folder, objectId, thumbnailCheck.type.extension),
          bytes: thumbnailBytes,
          mimeType: thumbnailCheck.type.mime,
        }).catch((error: unknown) => {
          // A thumbnail is a convenience; the file is the thing.
          logger.warn({ event: 'storage.thumbnail_skipped', error });
          return null;
        });
      }
    }

    const originalName = formData.get('originalName');
    // Keep the name the person recognises, with the extension we actually stored.
    const displayName = safeFilename(
      typeof originalName === 'string' && originalName.length > 0
        ? /\.[^./]+$/.test(originalName)
          ? originalName.replace(/\.[^.]+$/, `.${validation.type.extension}`)
          : `${originalName}.${validation.type.extension}`
        : file.name,
    );

    let registered: { attachment_id: string; version_id: string };
    try {
      registered = await query(session, (db) =>
        db.rpc<{ attachment_id: string; version_id: string }>('public.register_attachment', [
          session.workspaceId,
          validation.type!.kind,
          upload.ticketId,
          displayName,
          thumbnailUpload?.ticketId ?? null,
        ]),
      );
    } catch (error) {
      // The row was not written, so nothing vouches for the bytes: discard
      // both. This block covers the RPC only — after it commits the object is
      // part of the record and is never removed by this code (AUDIT B-3).
      await discardUpload(upload);
      if (thumbnailUpload) await discardUpload(thumbnailUpload);
      throw error;
    }

    return {
      status: 'success',
      data: {
        ...registered,
        filename: displayName,
        mime_type: validation.type.mime,
        kind: validation.type.kind,
      },
    };
  } catch (error) {
    const appError = AppError.from(error);
    logger.error({ event: 'action.upload_attachment', result: 'error', code: appError.code, error: appError });
    return { status: 'error', message: appError.message };
  }
}

/**
 * Deletes a file the OWNER uploaded by mistake.
 *
 * Soft: the row is archived and the object is collected by the daily cleanup
 * after the grace period, so an accidental click has hours to be regretted in.
 * `delete_attachment` refuses outright on anything that reached a publication —
 * a published week is a frozen record and its evidence goes with it.
 */
export const deleteAttachmentAction = formAction(
  { name: 'delete_attachment', successMessage: 'Archivo borrado.' },
  z.object({ attachmentId: z.string().uuid(), periodId: z.string().uuid().optional() }),
  async (input, session) => {
    await query(session, (db) => db.query('select public.delete_attachment($1)', [input.attachmentId]));

    if (input.periodId) {
      revalidatePath(`/semanas/${input.periodId}/editar`);
      revalidatePath(`/semanas/${input.periodId}`);
    }
    return undefined;
  },
);

const entitySchema = z.object({
  attachmentId: z.string().uuid(),
  entityType: z.enum(['PAYMENT', 'FINANCE_TRANSACTION']),
  entityId: z.string().uuid(),
  returnPath: zReturnPath,
});

/**
 * Attaches an uploaded file to a payment or a movement (§13). For a payment,
 * `share` makes the receipt visible to the CLIENT of that payment; a movement's
 * file is private whatever the flag says (BR-60).
 */
export const linkAttachmentAction = formAction(
  { name: 'link_attachment', successMessage: 'Archivo adjuntado.' },
  entitySchema.extend({ share: z.enum(['true', 'false']).optional() }),
  async (input, session) => {
    await query(session, (db) =>
      db.rpc('public.link_attachment', [input.attachmentId, input.entityType, input.entityId, input.share === 'true']),
    );
    revalidatePath(input.returnPath);
    if (input.entityType === 'PAYMENT') revalidatePath(`/cliente/pagos/${input.entityId}`);
    return undefined;
  },
);

export const setAttachmentSharedAction = formAction(
  { name: 'set_attachment_shared' },
  entitySchema.extend({ shared: z.enum(['true', 'false']) }),
  async (input, session) => {
    await query(session, (db) =>
      db.rpc('public.set_attachment_shared', [input.attachmentId, input.entityType, input.entityId, input.shared === 'true']),
    );
    revalidatePath(input.returnPath);
    revalidatePath(`/cliente/pagos/${input.entityId}`);
    return { shared: input.shared === 'true' };
  },
);

export const unlinkAttachmentAction = formAction(
  { name: 'unlink_attachment', successMessage: 'Archivo quitado.' },
  entitySchema,
  async (input, session) => {
    await query(session, (db) =>
      db.rpc('public.unlink_attachment', [input.attachmentId, input.entityType, input.entityId]),
    );
    revalidatePath(input.returnPath);
    if (input.entityType === 'PAYMENT') revalidatePath(`/cliente/pagos/${input.entityId}`);
    return undefined;
  },
);

/** Brings a file back from the bin while its object still exists (Feature D). */
export const restoreAttachmentAction = formAction(
  { name: 'restore_attachment', successMessage: 'Archivo restaurado.' },
  z.object({ attachmentId: z.string().uuid() }),
  async (input, session) => {
    await query(session, (db) => db.query('select public.restore_attachment($1)', [input.attachmentId]));
    revalidatePath('/ajustes/archivos');
    return undefined;
  },
);
