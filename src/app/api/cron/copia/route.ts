import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { cronSecretMatches } from '@/shared/env/cron-secret';
import { logger } from '@/shared/logging';
import { runScheduledBackup } from '@/modules/exports/scheduled-backup';

/**
 * The weekly copy outside Supabase (Vercel Cron, Mondays). A failure is an
 * HTTP 500 so the scheduler shows it, and a `job_runs` row so Salud does.
 */
export async function GET(request: NextRequest): Promise<Response> {
  if (!cronSecretMatches(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
  }
  const executionId = randomUUID().slice(0, 8);
  const result = await runScheduledBackup(executionId);
  logger.info({ event: 'cron.backup', result: result.ok ? 'ok' : 'error', executionId, context: result });
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
