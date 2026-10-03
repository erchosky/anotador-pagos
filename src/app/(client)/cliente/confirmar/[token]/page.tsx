import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CircleAlert, Clock } from 'lucide-react';
import { getSession, query } from '@/shared/auth';
import { Button, Card, CardContent, PageContainer, PageHeader, Section } from '@/shared/ui';
import { DEFAULT_MAX_EXTRA_MINOR } from '@/modules/confirmations/constants';
import { getConfirmationRequest } from '@/modules/confirmations/queries';
import { ConfirmationForm } from '@/modules/confirmations/components/confirmation-form';
import { ConfirmationSuccess } from '@/modules/confirmations/components/confirmation-success';
import { ConfirmationSummary } from '@/modules/confirmations/components/confirmation-summary';
import { Notice } from '@/modules/confirmations/components/notice';
import { RequestNewLinkForm } from '@/modules/confirmations/components/request-new-link-form';

export const metadata: Metadata = { title: 'Confirmar pago' };
export const dynamic = 'force-dynamic';

/**
 * The page the link opens.
 *
 * The token says which request; the session says who is asking. Without a
 * session we send the visitor to sign in and bring them straight back (§5).
 */
export default async function ConfirmPaymentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const session = await getSession();

  if (!session) {
    redirect(`/entrar?next=${encodeURIComponent(`/cliente/confirmar/${token}`)}`);
  }

  const request = await getConfirmationRequest(session, token);

  if (!request.found) {
    return (
      <PageContainer>
        <PageHeader title="Confirmación de pago" />
        <Notice
          icon={<CircleAlert aria-hidden />}
          title="Este enlace no es válido"
          description="Puede que se haya revocado o que el enlace esté incompleto. Pide uno nuevo."
        />
        <div className="pt-4">
          <Button asChild variant="secondary" block>
            <Link href="/cliente">Ir al inicio</Link>
          </Button>
        </div>
      </PageContainer>
    );
  }

  const lines = request.lines ?? [];

  // «Visto» for the OWNER: the first time the person it names opens it.
  if (request.status === 'PENDING' && request.can_confirm && request.request_id && session.role === 'CLIENT') {
    await query(session, (db) => db.query('select public.mark_viewed($1, $2)', ['confirmation_request', request.request_id])).catch(
      () => undefined,
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="Confirmación de pago"
        description={
          request.status === 'CONFIRMED'
            ? 'Ya has confirmado este pago.'
            : 'Revisa los datos antes de confirmarlos.'
        }
      />

      {request.status === 'CONFIRMED' && request.confirmed_at ? (
        <ConfirmationSuccess
          totalMinor={(request.payment_amount_minor ?? 0) + (request.extra_minor ?? 0)}
          confirmedAt={request.confirmed_at}
          paymentHref={request.payment_id ? `/cliente/pagos/${request.payment_id}` : undefined}
        />
      ) : null}

      {/* The snapshot is frozen, so it can drift from the payment it describes.
          Saying so is the whole point of freezing it (§25). */}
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
        lines={lines}
        timezone={session.timezone}
        extraMinor={request.extra_minor ?? 0}
      />

      {/* Never a form for a stale snapshot, whatever `can_confirm` says. */}
      {request.status === 'PENDING' && request.can_confirm && !request.payment_changed_since ? (
        <Section title="Tu confirmación">
          <ConfirmationForm
            token={token}
            statement={request.statement_text ?? ''}
            baseAmountMinor={request.payment_amount_minor ?? 0}
            maxExtraMinor={request.max_extra_minor ?? DEFAULT_MAX_EXTRA_MINOR}
          />
        </Section>
      ) : null}

      {/* Only ever seen by an account the request does not name: the OWNER is
          sent to their own side by the layout before reaching this page. */}
      {request.status === 'PENDING' && !request.can_confirm ? (
        <div className="pt-4">
          <Notice
            icon={<CircleAlert aria-hidden />}
            title="Esta confirmación no es para ti"
            description="Solo la persona a la que se envió este enlace puede confirmarlo."
          />
        </div>
      ) : null}

      {request.status === 'EXPIRED' ? (
        <div className="space-y-3 pt-4">
          <Notice
            icon={<Clock aria-hidden />}
            title="Este enlace ha caducado"
            description="Pide uno nuevo y podrás confirmar el pago igualmente."
          />
          {request.can_confirm ? <RequestNewLinkForm token={token} /> : null}
        </div>
      ) : null}

      {request.status === 'REVOKED' ? (
        <div className="pt-4">
          <Notice
            icon={<CircleAlert aria-hidden />}
            title="Esta solicitud ya no está activa"
            description="Se ha retirado. Si sigue haciendo falta, recibirás un enlace nuevo."
          />
        </div>
      ) : null}

      {request.status === 'CONFIRMED' ? (
        <p className="pt-6 text-center text-xs text-muted">{request.statement_text}</p>
      ) : null}
    </PageContainer>
  );
}
