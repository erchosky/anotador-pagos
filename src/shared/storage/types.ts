export interface StoredObject {
  path: string;
  size: number;
  mimeType: string;
}

export interface StorageProvider {
  readonly name: 'supabase' | 'filesystem';
  upload(path: string, data: Buffer, mimeType: string): Promise<StoredObject>;
  /** Short-lived URL; the caller has already checked permissions. */
  signedUrl(path: string, expiresInSeconds: number): Promise<string>;
  remove(paths: string[]): Promise<void>;
  /** Every object under `prefix` (a bucket or a folder inside it), as full `bucket/key` paths. */
  list(prefix: string): Promise<string[]>;
  /** Whether the object is physically there. */
  exists(path: string): Promise<boolean>;
  /** The bytes, for backup and for hash verification. */
  download(path: string): Promise<Buffer>;
}

export const BUCKETS = {
  attachments: 'attachments',
  thumbnails: 'thumbnails',
  exports: 'exports',
} as const;

