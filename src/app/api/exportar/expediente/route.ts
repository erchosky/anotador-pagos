import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getSession } from '@/shared/auth';
import { getPaymentDossier } from '@/modules/exports/dossier';
import { renderPaymentDossier } from '@/modules/exports/dossier-pdf';
import { respondWithExport } from '@/modules/exports/respond';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The payment dossier (Feature A). Either role may download it for a payment
 * they can see: what each gets is what their own RLS lets the loader read.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'No autenticado.' }, { status: 401 });

  const paymentId = request.nextUrl.searchParams.get('pago') ?? '';
  if (!UUID.test(paymentId)) return NextResponse.json({ error: 'Pago no válido.' }, { status: 400 });

  return respondWithExport({
    session,
    kind: 'PDF',
    filename: `expediente-${paymentId.slice(0, 8)}.pdf`,
    scope: { report: 'payment_dossier', payment_id: paymentId },
    sharedWithClient: session.role === 'CLIENT',
    generate: async () => renderPaymentDossier(await getPaymentDossier(session, paymentId), session.timezone),
  });
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
