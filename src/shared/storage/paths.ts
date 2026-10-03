/**
 * The one representation of a storage path.
 *
 * The database stores `bucket/key` — `attachments/<workspace>/<folder>/<id>.png`
 * — and every reader of that string (uploads, signed URLs, deletion, backup,
 * restore, the cleanup job, the health audit) must split it the same way, or
 * one of them ends up looking for `attachments/attachments/…`. That is exactly
 * what `pnpm backup` did before this module existed (AUDIT_2026-09-15.md, B-1).
 *
 * Pure: no `server-only`, so scripts and tests can use it.
 */

export const STORAGE_BUCKETS = ['attachments', 'thumbnails', 'exports'] as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

export interface StorageLocation {
  bucket: StorageBucket;
  /** The object key inside the bucket, never starting with `/`. */
  key: string;
}

const KEY_SEGMENT = /^[A-Za-z0-9._-]+$/;

/**
 * Splits a stored path into bucket and key, or throws. Strict on purpose: a
 * path we did not issue (a `..`, an empty segment, an unknown bucket, a
 * backslash) is refused rather than guessed at.
 */
export function parseStoragePath(path: string): StorageLocation {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) {
    throw new Error(`Invalid storage path: ${JSON.stringify(path)}`);
  }
  const [bucket, ...rest] = path.split('/');
  if (!STORAGE_BUCKETS.includes(bucket as StorageBucket)) {
    throw new Error(`Unknown storage bucket in path: ${path}`);
  }
  if (rest.length === 0 || rest.some((segment) => !KEY_SEGMENT.test(segment) || segment === '.' || segment === '..')) {
    throw new Error(`Invalid storage key in path: ${path}`);
  }
  return { bucket: bucket as StorageBucket, key: rest.join('/') };
}

/** The workspace an object belongs to, read from its path, or null. */
export function workspaceOfPath(path: string): string | null {
  try {
    const { key } = parseStoragePath(path);
    const workspace = key.split('/')[0];
    return workspace && UUID.test(workspace) ? workspace.toLowerCase() : null;
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Paths issued by the application, all under the workspace they belong to. */
export function attachmentPath(workspaceId: string, folder: string, objectId: string, extension: string): string {
  return `attachments/${workspaceId}/${folder}/${objectId}.${extension}`;
}

export function thumbnailPath(workspaceId: string, folder: string, objectId: string, extension: string): string {
  return `thumbnails/${workspaceId}/${folder}/${objectId}.${extension}`;
}

export function signaturePath(workspaceId: string, folder: string, objectId: string): string {
  return `attachments/${workspaceId}/firmas/${folder}/${objectId}.png`;
}
