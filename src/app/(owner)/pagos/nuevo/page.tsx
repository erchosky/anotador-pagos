import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { todayInWorkspace } from '@/shared/dates';
import { Button, EmptyState, List, PageContainer, PageHeader } from '@/shared/ui';
import { getPaymentFormOptions } from '@/modules/payments/queries';
import { PaymentForm } from '@/modules/payments/components/payment-form';
import { getPaymentNotice, paymentNoticeProofUrl } from '@/modules/payment-notices/queries';
import { ClosedNotice, NoticeCard } from '@/modules/payment-notices/components/notice-card';

export const metadata: Metadata = { title: 'Registrar pago' };
export const dynamic = 'force-dynamic';

export default async function NewPaymentPage({
  searchParams,
}: {
  searchParams: Promise<{ semana?: string; aviso?: string }>;
}) {
  const session = await requireOwnerPage();
  const { semana, aviso } = await searchParams;
  const noticeId = aviso && /^[0-9a-f-]{36}$/i.test(aviso) ? aviso : null;
  const [options, notice] = await Promise.all([
    getPaymentFormOptions(session),
    noticeId ? getPaymentNotice(session, noticeId) : Promise.resolve(null),
  ]);
  const openNotice = notice?.status === 'OPEN' ? notice : null;
  const proofUrl = openNotice?.has_proof ? await paymentNoticeProofUrl(session, openNotice.id) : null;
  const today = todayInWorkspace(new Date(), session.timezone);

  return (
    <PageContainer width="wide">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/pagos">
            <ArrowLeft aria-hidden />
            Pagos
          </Link>
        </Button>
      </div>

      <PageHeader title="Registrar pago" description="Anota lo que has cobrado y a qué cuotas se aplica." />

      {options.accounts.length === 0 ? (
        <List>
          <EmptyState
            title="Necesitas una cuenta antes de registrar un pago."
            description="Crea la cuenta donde recibes el dinero (PayPal, banco o efectivo)."
            action={
              <Button asChild size="sm">
                <Link href="/finanzas/cuentas/nueva">Crear cuenta</Link>
              </Button>
            }
          />
        </List>
      ) : (
        <>
          {openNotice ? <NoticeCard notice={openNotice} proofUrl={proofUrl} /> : notice ? <ClosedNotice notice={notice} /> : null}
          <PaymentForm
            // A new key empties the form once the notice it was filled from is closed.
            key={openNotice?.id ?? 'blank'}
            options={options}
            today={today}
            idempotencyKey={randomUUID()}
            preselectedPeriodId={semana}
            {...(openNotice
              ? { notice: { id: openNotice.id, amount_minor: openNotice.amount_minor, paid_on: openNotice.paid_on, payment_method_id: openNotice.payment_method_id } }
              : {})}
          />
        </>
      )}
    </PageContainer>
  );
}
