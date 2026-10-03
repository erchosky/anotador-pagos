import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getSession } from '@/shared/auth';
import { parseDateRange, todayInWorkspace } from '@/shared/dates';
import { getWorkbookData, getWorkspaceName } from '@/modules/exports/queries';
import { buildWorkbook } from '@/modules/exports/workbook';
import { respondWithExport } from '@/modules/exports/respond';

/** OWNER only: the full workbook of everything in a range (§113). */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'No autenticado.' }, { status: 401 });
  if (session.role !== 'OWNER') return NextResponse.json({ error: 'No autorizado.' }, { status: 403 });

  const today = todayInWorkspace(new Date(), session.timezone);
  const parsed = parseDateRange(
    request.nextUrl.searchParams.get('desde'),
    request.nextUrl.searchParams.get('hasta'),
    { from: `${today.slice(0, 4)}-01-01`, to: today },
  );
  if (!parsed.ok) return NextResponse.json({ error: parsed.message }, { status: 400 });
  const { from, to } = parsed.range;

  return respondWithExport({
    session,
    kind: 'XLSX',
    filename: `anotador-${from}-${to}.xlsx`,
    scope: { from, to },
    generate: async () => buildWorkbook(await getWorkbookData(session, from, to), await getWorkspaceName(session), session.timezone),
  });
}

export const runtime = 'nodejs';
