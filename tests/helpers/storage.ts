/**
 * Upload tickets for tests (0048).
 *
 * What the server does before calling a financial function: validate the
 * bytes, put the object in storage, write the ticket. Tests need the same
 * three steps, with real bytes under `.uploads/`, so a backup drill or an
 * existence check finds what the row describes.
 */

import { createHash, randomUUID } from 'node:crypto';
import { seedPng } from '../../scripts/db-seed';
import { removeObject, uploadObject } from '../../scripts/storage-io';
import { asService, asUser } from './db';
import type { World } from './world';

export type TicketPurpose = 'ATTACHMENT' | 'THUMBNAIL' | 'SIGNATURE' | 'PAYMENT_PROOF';

export interface Ticket {
  ticketId: string;
  path: string;
  bytes: Buffer;
  sha256: Buffer;
}

export interface TicketOptions {
  workspaceId: string;
  userId: string;
  purpose: TicketPurpose;
  /** Defaults to a path under the workspace, as the application issues them. */
  path?: string;
  bytes?: Buffer;
  mimeType?: string;
  /** Defaults to one hour from now. */
  expiresAt?: Date;
  /** Skip writing the object, to simulate a ticket whose bytes are missing. */
  withoutObject?: boolean;
}

export function pngBytes(label: string = randomUUID()): Buffer {
  return seedPng(label);
}

/** Writes the object and its ticket, exactly as `storeUpload` does. */
export async function issueTicket(options: TicketOptions): Promise<Ticket> {
  const bytes = options.bytes ?? pngBytes();
  const mimeType = options.mimeType ?? 'image/png';
  const extension = mimeType === 'application/pdf' ? 'pdf' : mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1] ?? 'bin';
  const folder = options.purpose === 'SIGNATURE' ? 'firmas' : randomUUID();
  const bucket = options.purpose === 'THUMBNAIL' ? 'thumbnails' : 'attachments';
  const path = options.path ?? `${bucket}/${options.workspaceId}/${folder}/${randomUUID()}.${extension}`;
  const sha256 = createHash('sha256').update(bytes).digest();

  if (!options.withoutObject) await uploadObject(path, bytes, mimeType);

  const ticketId = await asService(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `insert into public.storage_uploads (workspace_id, user_id, purpose, storage_path, mime_type, size_bytes, sha256, width, height, expires_at)
       values ($1, $2, $3::public.upload_purpose, $4, $5, $6, $7, 1, 1, $8)
       returning id`,
      [options.workspaceId, options.userId, options.purpose, path, mimeType, bytes.length, sha256, options.expiresAt ?? new Date(Date.now() + 3_600_000)],
    );
    return rows[0]!.id;
  });

  return { ticketId, path, bytes, sha256 };
}

export async function removeTicketObject(ticket: Ticket): Promise<void> {
  await removeObject(ticket.path);
}

export interface RegisteredAttachment {
  attachment_id: string;
  version_id: string;
  path: string;
  bytes: Buffer;
}

/** The OWNER uploads and registers a file, through a ticket. */
export async function registerAttachment(
  world: Pick<World, 'workspaceId' | 'ownerId'>,
  kind: 'IMAGE' | 'DOCUMENT' = 'IMAGE',
  options: { filename?: string; bytes?: Buffer; mimeType?: string } = {},
): Promise<RegisteredAttachment> {
  const mimeType = options.mimeType ?? (kind === 'IMAGE' ? 'image/png' : 'application/pdf');
  const bytes = options.bytes ?? (kind === 'IMAGE' ? pngBytes() : Buffer.from('%PDF-1.7\n' + randomUUID()));
  const ticket = await issueTicket({ workspaceId: world.workspaceId, userId: world.ownerId, purpose: 'ATTACHMENT', bytes, mimeType });
  const registered = await asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ result: { attachment_id: string; version_id: string } }>(
      `select public.register_attachment($1, $2::public.attachment_kind, $3, $4, null) as result`,
      [world.workspaceId, kind, ticket.ticketId, options.filename ?? (kind === 'IMAGE' ? 'foto.png' : 'documento.pdf')],
    );
    return rows[0]!.result;
  });
  return { ...registered, path: ticket.path, bytes };
}

/** A signature ticket for the CLIENT, ready to be consumed by a confirmation. */
export async function signatureTicket(
  world: Pick<World, 'workspaceId'>,
  clientId: string,
  options: Partial<Omit<TicketOptions, 'workspaceId' | 'userId' | 'purpose'>> = {},
): Promise<Ticket> {
  return issueTicket({ workspaceId: world.workspaceId, userId: clientId, purpose: 'SIGNATURE', ...options });
}
