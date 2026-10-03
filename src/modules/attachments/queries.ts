import 'server-only';

import { query, type Session } from '@/shared/auth';
import { storage } from '@/shared/storage';

export interface ReadableAttachment {
  attachment_id: string;
  version_id: string;
  storage_path: string;
  thumbnail_path: string | null;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  visibility: 'PRIVATE' | 'SHARED';
}

export interface ResolvedAsset {
  url: string;
  filename: string;
  mime: string;
}

/** Signed URLs live 5 minutes: long enough to render, short enough to matter. */
const SIGNED_URL_TTL_SECONDS = 300;

/**
 * Turns the attachment ids referenced by a set of blocks into signed URLs.
 * Authorisation happens in SQL (`readable_attachments`), so this is safe for
 * both the OWNER and the CLIENT with no branching here.
 */
export async function resolveAttachmentUrls(
  session: Session,
  blocks: Array<{ attachment_id: string | null }>,
): Promise<Record<string, ResolvedAsset>> {
  const ids = [...new Set(blocks.map((block) => block.attachment_id).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return {};

  const rows = await query(session, (db) =>
    db.query<ReadableAttachment>('select * from public.readable_attachments($1::uuid[])', [ids]),
  );

  const provider = await storage();
  const resolved: Record<string, ResolvedAsset> = {};

  await Promise.all(
    rows.map(async (row) => {
      const asset: ResolvedAsset = {
        url: await provider.signedUrl(row.storage_path, SIGNED_URL_TTL_SECONDS),
        filename: row.original_filename,
        mime: row.mime_type,
      };
      // Blocks reference either the attachment (draft) or its frozen version
      // (publication); both keys point at the same asset.
      resolved[row.attachment_id] = asset;
      resolved[row.version_id] = asset;
    }),
  );

  return resolved;
}

export interface EntityAttachment {
  attachment_id: string;
  version_id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  /** Whether this link shares the file with the CLIENT of this payment (0048: per link, not per file). */
  visibility: 'PRIVATE' | 'SHARED';
  created_at: string;
  /** Uploaded by the CLIENT (only possible through the dormant proposal path; always false in V1). */
  uploaded_by_client: boolean;
  /** Short-lived signed URL, or null when it could not be issued. */
  url: string | null;
}

/** The files on a payment or a movement, for the OWNER, with URLs to open them. */
export async function listEntityAttachments(
  session: Session,
  entityType: 'PAYMENT' | 'FINANCE_TRANSACTION',
  entityId: string,
): Promise<EntityAttachment[]> {
  const rows = await query(session, (db) =>
    db.query<Omit<EntityAttachment, 'url'> & { storage_path?: string }>(
      `select e.*, av.storage_path
       from public.entity_attachments($1::public.attachment_entity, $2) e
       join public.attachment_versions av on av.id = e.version_id`,
      [entityType, entityId],
    ),
  );
  const provider = await storage();
  return Promise.all(
    rows.map(async ({ storage_path, ...row }) => ({
      ...row,
      size_bytes: Number(row.size_bytes),
      url: storage_path ? await provider.signedUrl(storage_path, SIGNED_URL_TTL_SECONDS) : null,
    })),
  );
}

export interface ClientPaymentAttachment {
  attachment_id: string;
  version_id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  url: string | null;
}

/** Receipts shared on a payment the CLIENT is party to; the path is resolved by `readable_attachments`. */
export async function listClientPaymentAttachments(session: Session, paymentId: string): Promise<ClientPaymentAttachment[]> {
  const rows = await query(session, async (db) => {
    const visible = await db.query<{ attachment_version_id: string; original_filename: string; mime_type: string; size_bytes: string }>(
      `select attachment_version_id, original_filename, mime_type, size_bytes
       from public.client_payment_attachments where payment_id = $1`,
      [paymentId],
    );
    if (visible.length === 0) return [];
    const readable = await db.query<ReadableAttachment>('select * from public.readable_attachments($1::uuid[])', [
      visible.map((row) => row.attachment_version_id),
    ]);
    return readable;
  });
  const provider = await storage();
  return Promise.all(
    rows.map(async (row) => ({
      attachment_id: row.attachment_id,
      version_id: row.version_id,
      original_filename: row.original_filename,
      mime_type: row.mime_type,
      size_bytes: Number(row.size_bytes),
      url: await provider.signedUrl(row.storage_path, SIGNED_URL_TTL_SECONDS),
    })),
  );
}
