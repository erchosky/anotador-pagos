import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { requireClientPage } from '@/shared/auth';
import { Button, PageContainer } from '@/shared/ui';
import { getPaymentReceipt } from '@/modules/receipts/queries';
import { ReceiptView } from '@/modules/receipts/components/receipt';

/** The CLIENT's own receipt: the same page a shared link opens, without needing one. */
export const metadata: Metadata = { title: 'Recibo', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function ClientReceiptPage({ params }: { params: Promise<{ paymentId: string }> }) {
  const session = await requireClientPage();
  const { paymentId } = await params;
  const result = await getPaymentReceipt(session, paymentId);

  if (!result.found) notFound();

  return (
    <PageContainer width="narrow">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={`/cliente/pagos/${paymentId}`}>
            <ArrowLeft aria-hidden />
            Pago
          </Link>
        </Button>
      </div>
      <ReceiptView receipt={result.receipt} />
    </PageContainer>
  );
}
