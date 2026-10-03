import 'server-only';

import { createHash } from 'node:crypto';
import { withServiceRole } from '@/shared/database';
import { logger } from '@/shared/logging';
import { storage } from './index';
import { parseStoragePath, workspaceOfPath } from './paths';

/**
 * Upload tickets (0048, SECURITY.md §Uploads).
 *
 * The server is the only party that has seen the bytes: it validated the
 * magic numbers, measured the size, computed the hash and put the object in
 * storage. What it writes here is that testimony. A financial function then
 * consumes the ticket — same user, same workspace, right purpose, not expired,
 * not used — in the same transaction as the row it creates, so a signature or
 * a receipt can never be *described* into the database by a caller who did
 * not upload it.
 */

export type UploadPurpose = 'ATTACHMENT' | 'THUMBNAIL' | 'SIGNATURE' | 'PAYMENT_PROOF';

export interface StoredUpload {
  ticketId: string;
  path: string;
  sha256: Buffer;
  sizeBytes: number;
}

export interface StoreUploadOptions {
  workspaceId: string;
  userId: string;
  purpose: UploadPurpose;
  path: string;
  bytes: Uint8Array;
  mimeType: string;
  width?: number | null;
  height?: number | null;
}

/** Tickets are short-lived: a form is submitted within minutes or not at all. */
const TICKET_TTL = '30 minutes';

/**
 * Stores the object and issues its ticket. If the ticket cannot be written the
 * object is removed again: there must never be bytes nobody vouches for.
 */
export async function storeUpload(options: StoreUploadOptions): Promise<StoredUpload> {
  const { bucket } = parseStoragePath(options.path);
  const owner = workspaceOfPath(options.path);
  if (owner !== options.workspaceId.toLowerCase() || (bucket !== 'attachments' && bucket !== 'thumbnails')) {
    throw new Error('An upload path must sit under its own workspace');
  }
  if (options.bytes.byteLength === 0) {
    throw new Error('An upload has bytes');
  }

  const provider = await storage();
  await provider.upload(options.path, Buffer.from(options.bytes), options.mimeType);

  const sha256 = createHash('sha256').update(options.bytes).digest();

  try {
    const row = await withServiceRole((db) =>
      db.one<{ id: string }>(
        `insert into public.storage_uploads
           (workspace_id, user_id, purpose, storage_path, mime_type, size_bytes, sha256, width, height, expires_at)
         values ($1, $2, $3::public.upload_purpose, $4, $5, $6, $7, $8, $9, now() + $10::interval)
         returning id`,
        [
          options.workspaceId,
          options.userId,
          options.purpose,
          options.path,
          options.mimeType,
          options.bytes.byteLength,
          sha256,
          options.width ?? null,
          options.height ?? null,
          TICKET_TTL,
        ],
      ),
    );
    if (!row) throw new Error('The upload ticket was not written');
    return { ticketId: row.id, path: options.path, sha256, sizeBytes: options.bytes.byteLength };
  } catch (error) {
    await provider.remove([options.path]).catch((cleanupError: unknown) => {
      logger.error({ event: 'storage.orphan', entityType: 'upload', error: cleanupError, context: { path: options.path } });
    });
    throw error;
  }
}

/**
 * Compensation for a ticket whose consumer did **not** commit: the object goes
 * and the ticket with it. Never call this after the consuming transaction has
 * committed — at that point the bytes are evidence, and evidence stays.
 */
export async function discardUpload(upload: Pick<StoredUpload, 'ticketId' | 'path'>): Promise<void> {
  const provider = await storage();
  await provider.remove([upload.path]).catch((error: unknown) => {
    logger.error({ event: 'storage.orphan', entityType: 'upload', error, context: { path: upload.path } });
  });
  await withServiceRole((db) =>
    db.query('delete from public.storage_uploads where id = $1 and consumed_at is null', [upload.ticketId]),
  ).catch((error: unknown) => {
    logger.error({ event: 'storage.ticket_discard_failed', error, context: { ticketId: upload.ticketId } });
  });
}
