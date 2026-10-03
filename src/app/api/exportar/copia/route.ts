import { NextResponse } from 'next/server';
import { getSession } from '@/shared/auth';
import { todayInWorkspace } from '@/shared/dates';
import { buildBackup } from '@/modules/exports/backup';
import { respondWithExport } from '@/modules/exports/respond';

/** OWNER only: everything, in a form that outlives this application (§117). */
export async function GET(): Promise<Response> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'No autenticado.' }, { status: 401 });
  if (session.role !== 'OWNER') return NextResponse.json({ error: 'No autorizado.' }, { status: 403 });

  const today = todayInWorkspace(new Date(), session.timezone);

  return respondWithExport({
    session,
    kind: 'BACKUP',
    filename: `copia-anotador-${today}.zip`,
    scope: { kind: 'full' },
    generate: () => buildBackup(session),
  });
}

export const runtime = 'nodejs';
