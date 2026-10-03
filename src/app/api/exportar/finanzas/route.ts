import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getSession } from '@/shared/auth';
import { addMonths, monthKeyOf, todayInWorkspace } from '@/shared/dates';
import { getPrivateFinanceData, getWorkspaceName } from '@/modules/exports/queries';
import { renderPrivateFinanceReport } from '@/modules/exports/pdf';
import { readMonth, respondWithExport } from '@/modules/exports/respond';

/** OWNER only: this file contains the private ledger (§112, §220). */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'No autenticado.' }, { status: 401 });
  if (session.role !== 'OWNER') return NextResponse.json({ error: 'No autorizado.' }, { status: 403 });

  const today = todayInWorkspace(new Date(), session.timezone);
  const month = readMonth(request.nextUrl, monthKeyOf(addMonths(today, -1)));

  return respondWithExport({
    session,
    kind: 'PDF',
    filename: `finanzas-${month}.pdf`,
    scope: { report: 'private-finance', month },
    generate: async () =>
      renderPrivateFinanceReport(await getPrivateFinanceData(session, month), await getWorkspaceName(session)),
  });
}

export const runtime = 'nodejs';
