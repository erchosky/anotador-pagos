import 'server-only';

import { NextResponse } from 'next/server';
import { AppError } from '@/shared/errors';
import { logger } from '@/shared/logging';
import { withServiceRole } from '@/shared/database';
import type { Session } from '@/shared/auth';
import { isMonthKey } from '@/shared/dates';
import { checkRateLimit, RATE_LIMITS } from '@/shared/rate-limit';

export type ExportKind = 'PDF' | 'XLSX' | 'CSV' | 'ICS' | 'BACKUP';

/**
 * Records what was exported and when.
 *
 * This is system bookkeeping, not user data: the row is written with elevated
 * privileges because the CLIENT may legitimately download the professional
 * report while having no write access to `exports` at all.
 */
async function record(
  session: Session,
  kind: ExportKind,
  scope: Record<string, unknown>,
  sizeBytes: number,
  sharedWithClient: boolean,
) {
  await withServiceRole((db) =>
    db.query(
      `insert into public.exports
         (workspace_id, kind, scope, params_hash, status, size_bytes, shared_with_client, requested_by, completed_at)
       values ($1, $2::public.export_kind, $3::jsonb, md5($3::text), 'READY', $4, $5, $6, now())`,
      [
        session.workspaceId,
        kind,
        JSON.stringify(scope),
        sizeBytes,
        sharedWithClient,
        session.userId,
      ],
    ),
  );
}

const CONTENT_TYPES: Record<ExportKind, string> = {
  PDF: 'application/pdf',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  CSV: 'text/csv; charset=utf-8',
  ICS: 'text/calendar; charset=utf-8',
  BACKUP: 'application/zip',
};

/**
 * Wraps every export route: permission check, rate limit, generation, audit
 * record and a download response. Generation happens on request rather than
 * being stored, so there is no bucket to purge and no stale file to serve
 * (EXPORTS.md).
 */
export async function respondWithExport(options: {
  session: Session;
  kind: ExportKind;
  filename: string;
  scope: Record<string, unknown>;
  /** True for files built from the CLIENT projection, which either role may take. */
  sharedWithClient?: boolean;
  generate: () => Promise<Buffer>;
}): Promise<Response> {
  const startedAt = performance.now();

  try {
    await checkRateLimit(RATE_LIMITS.export(options.session.userId));
    const body = await options.generate();
    await record(
      options.session,
      options.kind,
      options.scope,
      body.byteLength,
      options.sharedWithClient ?? false,
    );

    logger.info({
      event: 'export.generated',
      actorId: options.session.userId,
      workspaceId: options.session.workspaceId,
      entityType: options.kind,
      durationMs: Math.round(performance.now() - startedAt),
      result: 'ok',
    });

    return new NextResponse(new Uint8Array(body), {
      headers: {
        'Content-Type': CONTENT_TYPES[options.kind],
        'Content-Length': String(body.byteLength),
        'Content-Disposition': `attachment; filename="${options.filename}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    const appError = AppError.from(error);
    logger.error({ event: 'export.failed', code: appError.code, error: appError, entityType: options.kind });

    const status = appError.code === 'RATE_LIMITED' ? 429 : appError.code === 'FORBIDDEN' ? 403 : 500;
    return NextResponse.json({ error: appError.message }, { status });
  }
}

export function readMonth(url: URL, fallback: string): string {
  const month = url.searchParams.get('mes');
  return isMonthKey(month) ? month : fallback;
}
