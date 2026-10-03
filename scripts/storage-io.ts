/**
 * Object storage for the scripts (backup, restore, drills).
 *
 * The application's providers are `server-only` modules, so the scripts carry
 * this thin twin — same path rule (src/shared/storage/paths.ts), same two
 * back ends: Supabase Storage when the environment names a project, the
 * `.uploads/` directory otherwise. A path is always the stored form,
 * `<bucket>/<key>`, and is split exactly once, here.
 */

import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseStoragePath } from '../src/shared/storage/paths';

export type ScriptStorageKind = 'supabase' | 'filesystem';

function isFilesystem(): boolean {
  if (process.env.STORAGE_PROVIDER === 'supabase') return false;
  return process.env.STORAGE_PROVIDER === 'filesystem' || process.env.AUTH_PROVIDER === 'local' || !process.env.SUPABASE_SERVICE_ROLE_KEY;
}

function localTarget(path: string): string {
  const { bucket, key } = parseStoragePath(path);
  return resolve(process.cwd(), '.uploads', bucket, key);
}

async function supabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Storage necesita NEXT_PUBLIC_SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY');
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(url, key, { auth: { persistSession: false } }).storage;
}

export function storageKind(): ScriptStorageKind {
  return isFilesystem() ? 'filesystem' : 'supabase';
}

export async function downloadObject(path: string): Promise<Buffer> {
  if (isFilesystem()) return readFile(localTarget(path));
  const { bucket, key } = parseStoragePath(path);
  const { data, error } = await (await supabase()).from(bucket).download(key);
  if (error || !data) throw new Error(`No se ha podido descargar ${path}: ${error?.message}`);
  return Buffer.from(await data.arrayBuffer());
}

export async function uploadObject(path: string, bytes: Buffer, mimeType: string): Promise<void> {
  if (isFilesystem()) {
    const target = localTarget(path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes, { mode: 0o600 });
    return;
  }
  const { bucket, key } = parseStoragePath(path);
  const { error } = await (await supabase()).from(bucket).upload(key, bytes, { contentType: mimeType, upsert: false });
  if (error) throw new Error(`No se ha podido subir ${path}: ${error.message}`);
}

export async function removeObject(path: string): Promise<void> {
  if (isFilesystem()) {
    await rm(localTarget(path), { force: true });
    return;
  }
  const { bucket, key } = parseStoragePath(path);
  await (await supabase()).from(bucket).remove([key]);
}

export async function objectExists(path: string): Promise<boolean> {
  if (isFilesystem()) {
    try {
      return (await stat(localTarget(path))).isFile();
    } catch {
      return false;
    }
  }
  const { bucket, key } = parseStoragePath(path);
  const { data, error } = await (await supabase()).from(bucket).exists(key);
  if (error) throw new Error(`No se ha podido comprobar ${path}: ${error.message}`);
  return data;
}
