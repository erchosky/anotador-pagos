import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, CircleAlert, Clock } from 'lucide-react';
import { query, requireClientPage } from '@/shared/auth';
import { Button, Card, CardContent, PageContainer, PageHeader, Section } from '@/shared/ui';
import { DEFAULT_MAX_EXTRA_MINOR } from '@/modules/confirmations/constants';
import { getConfirmationRequestForPayment } from '@/modules/confirmations/queries';
import { ConfirmationForm } from '@/modules/confirmations/components/confirmation-form';
import { ConfirmationSuccess } from '@/modules/confirmations/components/confirmation-success';
import { ConfirmationSummary } from '@/modules/confirmations/components/confirmation-summary';
import { Notice } from '@/modules/confirmations/components/notice';

export const metadata: Metadata = { title: 'Confirmar pago' };
export const dynamic = 'force-dynamic';

/**
 * Confirming from inside the application.
 *
 * The same screen as the emailed link, reached from the CLIENT's own payment
 * instead. There is no token here and none is needed: the request names a
 * person, and the session says who is asking.
 */
export default async function ConfirmFromPaymentPage({
  params,
}: {
  params: Promise<{ paymentId: string }>;
}) {
  const session = await requireClientPage();
  const { paymentId } = await params;
  const request = await getConfirmationRequestForPayment(session, paymentId);

  if (request.status === 'PENDING' && request.can_confirm && request.request_id) {
    await query(session, (db) => db.query('select public.mark_viewed($1, $2)', ['confirmation_request', request.request_id])).catch(
      () => undefined,
    );
  }

  const back = (
    <div className="pb-3">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href={`/cliente/pagos/${paymentId}`}>
          <ArrowLeft aria-hidden />
          Volver al pago
        </Link>
      </Button>
    </div>
  );

  if (!request.found) {
    return (
      <PageContainer>
        {back}
        <PageHeader title="Confirmación de pago" />
        <Notice
          icon={<CircleAlert aria-hidden />}
          title="Este pago no tiene ninguna confirmación pendiente"
          description="Si hace falta confirmarlo, te llegará un aviso y aparecerá aquí."
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      {back}
      <PageHeader
        title="Confirmación de pago"
        description={
          request.status === 'CONFIRMED' ? 'Ya has confirmado este pago.' : 'Revisa los datos antes de confirmarlos.'
        }
      />

      {request.status === 'CONFIRMED' && request.confirmed_at ? (
        <ConfirmationSuccess
          totalMinor={(request.payment_amount_minor ?? 0) + (request.extra_minor ?? 0)}
          confirmedAt={request.confirmed_at}
          paymentHref={`/cliente/pagos/${paymentId}`}
        />
      ) : null}

      {request.payment_changed_since ? (
        <Card className="mb-4 border-warning/40">
          <CardContent className="flex items-start gap-3">
            <CircleAlert aria-hidden className="mt-0.5 size-5 shrink-0 text-warning" />
            <div>
              <p className="text-sm font-semibold">Este pago ha cambiado</p>
              <p className="text-sm text-muted">
                {request.status === 'CONFIRMED'
                  ? 'Se modificó después de que lo confirmaras. Lo que confirmaste sigue siendo lo que ves aquí abajo.'
                  : 'Este pago ha cambiado desde que se creó esta solicitud. Necesitas una nueva solicitud de confirmación.'}
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <ConfirmationSummary
        amountMinor={request.payment_amount_minor ?? 0}
        method={request.payment_method_display ?? null}
        paidAt={request.payment_paid_at ?? new Date().toISOString()}
        lines={request.lines ?? []}
        timezone={session.timezone}
        extraMinor={request.extra_minor ?? 0}
      />

      {/* Never a form for a stale snapshot, whatever `can_confirm` says. */}
      {request.status === 'PENDING' && request.can_confirm && !request.payment_changed_since ? (
        <Section title="Tu confirmación">
          <ConfirmationForm
            paymentId={paymentId}
            statement={request.statement_text ?? ''}
            baseAmountMinor={request.payment_amount_minor ?? 0}
            maxExtraMinor={request.max_extra_minor ?? DEFAULT_MAX_EXTRA_MINOR}
          />
        </Section>
      ) : null}

      {request.status === 'EXPIRED' ? (
        <div className="pt-4">
          <Notice
            icon={<Clock aria-hidden />}
            title="Esta solicitud ha caducado"
            description="Pídele una nueva y podrás confirmar el pago igualmente."
          />
        </div>
      ) : null}

      {request.status === 'REVOKED' ? (
        <div className="pt-4">
          <Notice
            icon={<CircleAlert aria-hidden />}
            title="Esta solicitud ya no está activa"
            description="Se retiró. Si sigue haciendo falta, recibirás una nueva."
          />
        </div>
      ) : null}
    </PageContainer>
  );
}
