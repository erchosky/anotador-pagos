import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, CircleCheck } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatDateTime } from '@/shared/dates';
import { Button, Card, CardContent, PageContainer, PageHeader, Section } from '@/shared/ui';
import { getConfirmationDetail } from '@/modules/confirmations/queries';
import { ConfirmationSummary } from '@/modules/confirmations/components/confirmation-summary';

export const metadata: Metadata = { title: 'Confirmación' };
export const dynamic = 'force-dynamic';

/** What the CLIENT accepted, exactly as they saw it (§23). */
export default async function ConfirmationDetailPage({
  params,
}: {
  params: Promise<{ paymentId: string; confirmationId: string }>;
}) {
  const session = await requireOwnerPage();
  const { paymentId, confirmationId } = await params;
  const confirmation = await getConfirmationDetail(session, confirmationId);

  if (!confirmation) notFound();

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={`/pagos/${paymentId}`}>
            <ArrowLeft aria-hidden />
            Pago
          </Link>
        </Button>
      </div>

      <PageHeader title="Confirmación" description={`Confirmado por ${confirmation.client_name}`} />

      <Card className="mb-4 border-positive/40">
        <CardContent className="flex items-start gap-3">
          <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-positive" />
          <div>
            <p className="text-sm font-semibold">{confirmation.client_name} confirmó este pago</p>
            <p className="text-sm text-muted">
              {formatDateTime(confirmation.confirmed_at, session.timezone)}
            </p>
          </div>
        </CardContent>
      </Card>

      <Section title="Lo que confirmó">
        <ConfirmationSummary
          amountMinor={confirmation.payment_amount_minor}
          method={confirmation.payment_method_display}
          paidAt={confirmation.payment_paid_at}
          lines={confirmation.lines}
          timezone={session.timezone}
          extraMinor={confirmation.extra_minor}
        />
      </Section>

      <Section title="Texto aceptado">
        <Card>
          <CardContent className="space-y-2">
            <p className="text-sm leading-relaxed">{confirmation.statement_text}</p>
            <p className="text-xs text-faint">Versión del texto: {confirmation.statement_version}</p>
          </CardContent>
        </Card>
      </Section>

      <Section title="Firma">
        <Card>
          <CardContent>
            {confirmation.signature_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={confirmation.signature_url}
                alt={`Firma de ${confirmation.client_name}`}
                className="w-full rounded-sm border border-border bg-white"
              />
            ) : (
              <p className="text-sm text-muted">No hemos podido cargar la firma.</p>
            )}
          </CardContent>
        </Card>
      </Section>

      <p className="pt-6 text-center text-xs text-faint">
        Una confirmación es un acuse de recibo: no mueve dinero ni cambia los importes.
      </p>
    </PageContainer>
  );
}
