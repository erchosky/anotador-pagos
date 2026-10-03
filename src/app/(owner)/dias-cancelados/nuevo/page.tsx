import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { isDateOnly, todayInWorkspace } from '@/shared/dates';
import { Button, EmptyState, List, PageContainer, PageHeader } from '@/shared/ui';
import { getCancellableAgreement } from '@/modules/day-cancellations/queries';
import { DayCancellationForm } from '@/modules/day-cancellations/components/day-cancellation-form';

export const metadata: Metadata = { title: 'Cancelar días' };
export const dynamic = 'force-dynamic';

export default async function NewDayCancellationPage({
  searchParams,
}: {
  searchParams: Promise<{ desde?: string; hasta?: string }>;
}) {
  const session = await requireOwnerPage();
  const { desde, hasta } = await searchParams;
  const agreement = await getCancellableAgreement(session);
  const today = todayInWorkspace(new Date(), session.timezone);
  const from = isDateOnly(desde) ? desde : today;
  const to = isDateOnly(hasta) && hasta >= from ? hasta : from;

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/dias-cancelados">
            <ArrowLeft aria-hidden />
            Días cancelados
          </Link>
        </Button>
      </div>

      <PageHeader
        title="Cancelar días"
        description={`Días que no vas a cobrar. ${agreement?.clientName ?? 'Tu cliente'} lo firmará como un pago, y entonces se descuentan.`}
      />

      {agreement ? (
        <DayCancellationForm
          agreementId={agreement.agreementId}
          clientName={agreement.clientName}
          initialFrom={from}
          initialTo={to}
          today={today}
        />
      ) : (
        <List>
          <EmptyState
            title="Todavía no hay ningún cliente en el acuerdo."
            description="Los días cancelados los firma tu cliente; cuando tenga su cuenta, podrás registrarlos."
          />
        </List>
      )}
    </PageContainer>
  );
}
