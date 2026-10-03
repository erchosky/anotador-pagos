import type { Metadata } from 'next';
import { orNotFound } from '@/shared/errors/page';
import { requireClientPage } from '@/shared/auth';
import { getClientPayment } from '@/modules/client/queries';
import { ClientPaymentDetailView } from '@/modules/client/components/payment-detail';
import { listClientPaymentAttachments } from '@/modules/attachments/queries';

export const metadata: Metadata = { title: 'Pago' };
export const dynamic = 'force-dynamic';

/** One payment, from the CLIENT's side. */
export default async function ClientPaymentPage({ params }: { params: Promise<{ paymentId: string }> }) {
  const session = await requireClientPage();
  const { paymentId } = await params;
  const payment = await orNotFound(getClientPayment(session, paymentId));
  const receipts = await listClientPaymentAttachments(session, paymentId);

  return (
    <ClientPaymentDetailView
      payment={payment}
      receipts={receipts}
      timezone={session.timezone}
      confirmationPath={payment.open_request_id ? `/cliente/pagos/${payment.id}/confirmar` : null}
    />
  );
}
