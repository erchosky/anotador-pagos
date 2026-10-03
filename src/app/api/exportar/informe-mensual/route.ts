import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getSession } from '@/shared/auth';
import { addMonths, monthKeyOf, todayInWorkspace } from '@/shared/dates';
import { getProfessionalReportData } from '@/modules/exports/queries';
import { renderProfessionalReport } from '@/modules/exports/pdf';
import { readMonth, respondWithExport } from '@/modules/exports/respond';

/**
 * The professional monthly report. Both roles may download it and both get the
 * same file, because it is built from the CLIENT projection either way (§111).
 */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'No autenticado.' }, { status: 401 });

  const today = todayInWorkspace(new Date(), session.timezone);
  const month = readMonth(request.nextUrl, monthKeyOf(addMonths(today, -1)));

  return respondWithExport({
    session,
    kind: 'PDF',
    filename: `informe-${month}.pdf`,
    scope: { report: 'professional', month },
    sharedWithClient: true,
    generate: async () => renderProfessionalReport(await getProfessionalReportData(session, month)),
  });
}

export const runtime = 'nodejs';
