import 'server-only';

import { createClient } from '@supabase/supabase-js';
import { AppError } from '@/shared/errors';
import { publicEnv, requireServiceRoleKey } from '@/shared/env';
import { parseStoragePath } from './paths';
import type { StorageProvider } from './types';

/**
 * Private buckets only. Reads always go through a short-lived signed URL issued
 * server-side after a permission check (STORAGE_POLICY.md).
 */
function client() {
  return createClient(publicEnv.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey(), {
    auth: { persistSession: false },
  });
}

/** `bucket/key` is the stored form; the API wants the two halves apart (paths.ts). */
const split = parseStoragePath;

export const supabaseStorage: StorageProvider = {
  name: 'supabase',

  async upload(path, data, mimeType) {
    const { bucket, key } = split(path);
    const { error } = await client().storage.from(bucket).upload(key, data, {
      contentType: mimeType,
      upsert: false,
    });
    if (error) throw new AppError('STORAGE', { cause: error });
    return { path, size: data.byteLength, mimeType };
  },

  async signedUrl(path, expiresInSeconds) {
    const { bucket, key } = split(path);
    const { data, error } = await client().storage.from(bucket).createSignedUrl(key, expiresInSeconds);
    if (error || !data) throw new AppError('STORAGE', { cause: error });
    return data.signedUrl;
  },

  async remove(paths) {
    const byBucket = new Map<string, string[]>();
    for (const path of paths) {
      const { bucket, key } = split(path);
      byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), key]);
    }
    for (const [bucket, keys] of byBucket) {
      const { error } = await client().storage.from(bucket).remove(keys);
      if (error) throw new AppError('STORAGE', { cause: error });
    }
  },

  async list(prefix) {
    // The Storage API lists one folder at a time and paginates; walk it.
    const [bucket, ...rest] = prefix.split('/');
    const api = client().storage.from(bucket!);
    const found: string[] = [];
    const folders: string[] = [rest.join('/')];
    while (folders.length) {
      const folder = folders.pop()!;
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await api.list(folder, { limit: 1000, offset });
        if (error) throw new AppError('STORAGE', { cause: error });
        for (const entry of data ?? []) {
          const path = folder ? `${folder}/${entry.name}` : entry.name;
          // A folder placeholder has no id; an object does.
          if (entry.id) found.push(`${bucket}/${path}`);
          else folders.push(path);
        }
        if (!data || data.length < 1000) break;
      }
    }
    return found;
  },

  async exists(path) {
    const { bucket, key } = split(path);
    const { data, error } = await client().storage.from(bucket).exists(key);
    if (error) throw new AppError('STORAGE', { cause: error });
    return data;
  },

  async download(path) {
    const { bucket, key } = split(path);
    const { data, error } = await client().storage.from(bucket).download(key);
    if (error || !data) throw new AppError('STORAGE', { cause: error });
    return Buffer.from(await data.arrayBuffer());
  },
};
