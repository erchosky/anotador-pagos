import { NextResponse, type NextRequest } from 'next/server';
import { cronSecretMatches } from '@/shared/env/cron-secret';
import { logger } from '@/shared/logging';
import { pushPendingNotifications } from '@/modules/push/send';

/**
 * Delivers the pushes for notifications pg_cron created (AUTOMATIONS.md).
 *
 * `run_notification_jobs()` runs inside PostgreSQL at 07:00 and writes the
 * inbox rows; nothing there can reach a browser. This route, scheduled a few
 * minutes later, carries the pushable ones out. It claims the rows as it
 * reads them, so running it twice — a retry, an overlap — sends nothing
 * twice, and the inbox is correct either way because it never depended on
 * this route at all.
 */
export async function GET(request: NextRequest): Promise<Response> {
  if (!cronSecretMatches(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
  }

  const pushed = await pushPendingNotifications([
    'INSTALLMENT_DUE_SOON',
    'PAYMENT_DAY',
    'INSTALLMENT_OVERDUE',
    'PAYMENT_OVERDUE',
  ]);
  logger.info({ event: 'cron.notifications_pushed', context: { pushed } });

  return NextResponse.json({ pushed });
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
