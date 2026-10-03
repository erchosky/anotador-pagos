import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { localDevelopmentSecret } from '@/shared/env/local-secret';
import { parseStoragePath } from './paths';
import { resolveInside } from './safe-path';
import type { StorageProvider } from './types';

/**
 * Development-only storage.
 *
 * With no Docker there is no local Supabase Storage, so files live under
 * `.uploads/` and are served by `/api/archivos/[...path]` with the same
 * short-lived signed-URL semantics as production (ADR-014).
 */
if (process.env.NODE_ENV === 'production') {
  throw new Error('The filesystem storage provider must never be used in production');
}

const ROOT = resolve(process.cwd(), '.uploads');

function safeJoin(path: string): string {
  // Same shape as production: `<bucket>/<key>` under the root. Parsing first
  // means a path the application never issued is refused here too.
  const { bucket, key } = parseStoragePath(path);
  const target = resolveInside(ROOT, `${bucket}/${key}`);
  if (!target) throw new Error('Path traversal blocked');
  return target;
}

/** A bucket root or a folder inside it; listing needs less than an object path does. */
function safePrefix(prefix: string): string {
  const target = resolveInside(ROOT, prefix);
  if (!target) throw new Error('Path traversal blocked');
  return target;
}

function signPath(path: string, expiresAt: number): string {
  return createHmac('sha256', localDevelopmentSecret()).update(`${path}:${expiresAt}`).digest('base64url');
}

export function verifyPathSignature(path: string, expiresAt: number, signature: string): boolean {
  if (Number.isNaN(expiresAt) || expiresAt < Date.now()) return false;
  const expected = Buffer.from(signPath(path, expiresAt));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export const filesystemStorage: StorageProvider = {
  name: 'filesystem',

  async upload(path, data, mimeType) {
    const target = safeJoin(path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
    return { path, size: data.byteLength, mimeType };
  },

  async signedUrl(path, expiresInSeconds) {
    const expiresAt = Date.now() + expiresInSeconds * 1000;
    const signature = signPath(path, expiresAt);
    return `/api/archivos/${path}?exp=${expiresAt}&sig=${signature}`;
  },

  async remove(paths) {
    await Promise.all(paths.map((path) => rm(safeJoin(path), { force: true })));
  },

  async list(prefix) {
    try {
      const entries = await readdir(safePrefix(prefix), { withFileTypes: true, recursive: true });
      return entries
        .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
        .map((entry) => relative(ROOT, resolve(entry.parentPath, entry.name)).split(sep).join('/'));
    } catch {
      return [];
    }
  },

  async exists(path) {
    try {
      return (await stat(safeJoin(path))).isFile();
    } catch {
      return false;
    }
  },

  async download(path) {
    return readFile(safeJoin(path));
  },
};

export const STORAGE_ROOT = ROOT;
