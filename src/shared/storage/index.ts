import 'server-only';

import type { StorageProvider } from './types';

export * from './types';
export * from './paths';

let cached: StorageProvider | undefined;

/** Supabase Storage in production; the filesystem substitute in development. */
export async function storage(): Promise<StorageProvider> {
  if (!cached) {
    if (process.env.NODE_ENV !== 'production' && process.env.STORAGE_PROVIDER !== 'supabase') {
      cached = (await import('./filesystem-storage')).filesystemStorage;
    } else {
      cached = (await import('./supabase-storage')).supabaseStorage;
    }
  }
  return cached;
}
