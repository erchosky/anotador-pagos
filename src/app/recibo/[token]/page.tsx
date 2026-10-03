import type { Metadata } from 'next';
import { CircleAlert, Clock } from 'lucide-react';
import { PageContainer } from '@/shared/ui';
import { getReceiptByToken } from '@/modules/receipts/queries';
import { ReceiptView } from '@/modules/receipts/components/receipt';

/**
 * The receipt a shared link opens.
 *
 * No session: the token is the authorisation, and the database checks it. The
 * page never receives an id it could be walked with, and there is nothing here
 * to navigate to — no nav, no links into the app, no other payment.
 */
export const metadata: Metadata = {
  title: 'Recibo',
  // A link meant for one person has no business in a search index.
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

const EXPLANATION: Record<'unknown' | 'revoked' | 'expired', { title: string; body: string }> = {
  unknown: {
    title: 'Este enlace no es válido',
    body: 'Puede que esté incompleto o que nunca haya existido. Pide uno nuevo a quien te lo envió.',
  },
  revoked: {
    title: 'Este enlace ya no está disponible',
    body: 'Se ha retirado. Pide uno nuevo a quien te lo envió.',
  },
  expired: {
    title: 'Este enlace ha caducado',
    body: 'Los recibos compartidos dejan de abrirse pasado un tiempo. Pide uno nuevo a quien te lo envió.',
  },
};

export default async function SharedReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const result = await getReceiptByToken(token);

  if (!result.found) {
    const { title, body } = EXPLANATION[result.reason];
    return (
      <PageContainer width="narrow">
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
          {result.reason === 'expired' ? (
            <Clock aria-hidden className="size-8 text-muted" />
          ) : (
            <CircleAlert aria-hidden className="size-8 text-muted" />
          )}
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="max-w-xs text-sm text-muted">{body}</p>
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer width="narrow">
      <div className="py-6">
        <ReceiptView receipt={result.receipt} />
      </div>
    </PageContainer>
  );
}
