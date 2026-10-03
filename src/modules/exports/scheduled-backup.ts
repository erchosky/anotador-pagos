import 'server-only';

import { del, list, put } from '@vercel/blob';
import type { Session } from '@/shared/auth';
import { withServiceRole } from '@/shared/database';
import { serverEnv } from '@/shared/env';
import { storage } from '@/shared/storage';
import { recordJobRun } from '@/modules/health/jobs';
import { buildBackup } from './backup';

/** Where the weekly copies live in the Vercel Blob store: outside Supabase on purpose. */
export const BACKUP_PREFIX = 'copias/';
/** Eight weekly copies: two months back, and a bad week never erases the good ones before it. */
export const BACKUPS_KEPT = 8;

export interface StoredBackup {
  pathname: string;
  size: number;
  uploadedAt: string;
}

/** The copies to delete so that only the newest `keep` remain. Pure, for the test. */
export function backupsToPrune(backups: ReadonlyArray<{ pathname: string; uploadedAt: string }>, keep = BACKUPS_KEPT): string[] {
  return [...backups]
    .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
    .slice(keep)
    .map((backup) => backup.pathname);
}

async function ownerSession(): Promise<Session | null> {
  return withServiceRole((db) =>
    db.one<Session>(
      `select m.user_id as "userId", p.username::text as username, p.display_name as "displayName",
              'OWNER' as role, m.workspace_id as "workspaceId", w.timezone,
              0 as "unreadCount", 'NORMAL' as mode
       from public.memberships m
       join public.profiles p on p.id = m.user_id
       join public.workspaces w on w.id = m.workspace_id
       where m.role = 'OWNER' and m.status = 'ACTIVE'
       order by m.created_at
       limit 1`,
    ),
  );
}

/**
 * The weekly copy (Vercel Cron, `/api/cron/copia`): the same ZIP as the
 * OWNER's download button, plus every file and signature, written to the
 * private Vercel Blob store, pruned to the last eight, recorded in
 * `job_runs` as `backup` so Salud shows when the last one landed. It reads
 * as the OWNER (their RLS), exactly like the button.
 */
export async function runScheduledBackup(executionId: string): Promise<{ ok: boolean; pathname?: string; size?: number; error?: string }> {
  const started = performance.now();
  const token = serverEnv().BLOB_READ_WRITE_TOKEN;
  const fail = async (error: string) => {
    await recordJobRun({ job: 'backup', executionId, ok: false, processed: 0, failed: 1, durationMs: Math.round(performance.now() - started), details: { error } });
    return { ok: false, error };
  };

  if (!token) return fail('BLOB_READ_WRITE_TOKEN no está configurado.');
  const session = await ownerSession();
  if (!session) return fail('No hay ningún titular activo.');

  try {
    const zip = await buildBackup(session, { files: await storage() });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const pathname = `${BACKUP_PREFIX}copia-anotador-${stamp}.zip`;
    await put(pathname, zip, { access: 'private', contentType: 'application/zip', addRandomSuffix: false, token });

    const { blobs } = await list({ prefix: BACKUP_PREFIX, token });
    const prune = backupsToPrune(blobs.map((blob) => ({ pathname: blob.pathname, uploadedAt: blob.uploadedAt.toISOString() })));
    if (prune.length > 0) await del(prune, { token });

    await recordJobRun({
      job: 'backup', executionId, ok: true, processed: 1, failed: 0,
      durationMs: Math.round(performance.now() - started),
      details: { pathname, size: zip.length, kept: Math.min(blobs.length, BACKUPS_KEPT), pruned: prune.length, destination: 'vercel-blob' },
    });
    return { ok: true, pathname, size: zip.length };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

/** The copies in the store, newest first, for Salud. */
export async function listScheduledBackups(): Promise<StoredBackup[]> {
  const token = serverEnv().BLOB_READ_WRITE_TOKEN;
  if (!token) return [];
  try {
    const { blobs } = await list({ prefix: BACKUP_PREFIX, token });
    return blobs
      .map((blob) => ({ pathname: blob.pathname, size: blob.size, uploadedAt: blob.uploadedAt.toISOString() }))
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  } catch {
    return [];
  }
}
