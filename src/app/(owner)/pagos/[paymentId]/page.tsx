import { randomUUID } from 'node:crypto';
import { orNotFound } from '@/shared/errors/page';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, FileDown, History } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatMoney } from '@/shared/money';
import { DAY_UNKNOWN_NOTE, dateOnlyOf, formatCompactDate, formatDateTime, formatPaymentDate, todayInWorkspace } from '@/shared/dates';
import { ActionZone, Badge, Button, Card, CardContent, List, Money, PageContainer, Row, Section, cn } from '@/shared/ui';
import { getPayment, listReallocatableWeeks } from '@/modules/payments/queries';
import { PaymentActions } from '@/modules/payments/components/payment-actions';
import { ReallocatePanel } from '@/modules/payments/components/reallocate-panel';
import { getPaymentConfirmationState } from '@/modules/confirmations/queries';
import { ConfirmationBlock } from '@/modules/confirmations/components/confirmation-block';
import { listEntityAttachments } from '@/modules/attachments/queries';
import { AttachmentPanel } from '@/modules/attachments/components/attachment-panel';
import { getReceiptLink } from '@/modules/receipts/queries';
import { ShareReceipt } from '@/modules/receipts/components/share-receipt';
import { describePaymentEvent } from '@/modules/payments/timeline';
import { InstallmentRow } from '@/modules/coverage/components/installment-timeline';

export const metadata: Metadata = { title: 'Pago' };
export const dynamic = 'force-dynamic';

export default async function PaymentDetailPage({ params }: { params: Promise<{ paymentId: string }> }) {
  const session = await requireOwnerPage();
  const { paymentId } = await params;
  const payment = await orNotFound(getPayment(session, paymentId));
  const [confirmation, attachments, weeks, receiptLink] = await Promise.all([
    getPaymentConfirmationState(session, paymentId),
    listEntityAttachments(session, 'PAYMENT', paymentId),
    payment.kind === 'PAYMENT' && payment.status === 'RECORDED' && !payment.historical
      ? listReallocatableWeeks(session, paymentId)
      : Promise.resolve([]),
    payment.kind === 'PAYMENT' ? getReceiptLink(session, paymentId) : Promise.resolve(null),
  ]);
  const today = todayInWorkspace(new Date(), session.timezone);
  const refundable = payment.amount_minor - payment.refunded_minor;
  const extraRefundable = payment.extra_minor - payment.extra_refunded_minor;
  const isRefund = payment.kind === 'REFUND';
  const live = payment.status === 'RECORDED';
  const returnPath = `/pagos/${paymentId}`;

  return (
    <PageContainer width="wide">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={isRefund && payment.parent_payment_id ? `/pagos/${payment.parent_payment_id}` : '/pagos'}>
            <ArrowLeft aria-hidden />
            {isRefund && payment.parent_payment_id ? 'Pago original' : 'Pagos'}
          </Link>
        </Button>
      </div>

      {/* The total is the headline and its label sits above it; the card below
          breaks it down but never prints the total a second time. */}
      <header className="flex flex-col gap-4 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase tracking-wide text-muted">
            {isRefund ? 'Total devuelto' : 'Total recibido'}
          </p>
          <p data-testid="payment-total">
            <Money
              value={isRefund ? -(payment.amount_minor + payment.extra_minor) : payment.amount_minor + payment.extra_minor}
              colored={isRefund}
              className={cn('block text-4xl font-semibold leading-none tracking-tight', payment.status === 'VOIDED' && 'line-through opacity-60')}
            />
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5 sm:justify-end">
          {payment.status === 'VOIDED' ? <Badge tone="danger">Anulado</Badge> : <Badge tone="positive">Registrado</Badge>}
          {/* What kind of payment this is: it used to label the figure, and
              the figure now labels itself. */}
          {isRefund ? <Badge tone="neutral">Reembolso</Badge> : null}
          {payment.month_total ? (
            <Badge tone="neutral">Total histórico del mes</Badge>
          ) : payment.historical ? (
            <Badge tone="neutral">Pago histórico</Badge>
          ) : null}
          {payment.confirmation_status === 'CONFIRMED' ? <Badge tone="positive">Confirmado por el cliente</Badge> : null}
          {payment.confirmation_status === 'PENDING' ? <Badge tone="warning">Confirmación pendiente</Badge> : null}
          {payment.refunded_minor > 0 ? (
            <Badge tone="warning">
              {payment.refunded_minor >= payment.amount_minor ? 'Reembolsado' : 'Reembolsado en parte'}
            </Badge>
          ) : null}
          {live && payment.unallocated_minor > 0 ? <Badge tone="accent">Saldo a favor</Badge> : null}
          {!isRefund ? (
            <Button asChild variant="secondary" size="sm" className="ml-1">
              <a href={`/api/exportar/expediente?pago=${payment.id}`}>
                <FileDown aria-hidden />
                Descargar expediente
              </a>
            </Button>
          ) : null}
        </div>
      </header>

      {payment.status === 'VOIDED' ? (
        <Card className="mb-4 border-danger/40">
          <CardContent>
            <p className="text-sm text-danger">
              {isRefund ? 'Este reembolso está anulado' : 'Este pago está anulado'}
              {payment.void_reason ? `: ${payment.void_reason}` : '.'} Se conserva por trazabilidad; no cuenta en ningún saldo.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {payment.historical ? (
        <Card className="mb-4">
          <CardContent>
            <p className="text-sm text-muted">
              Dinero recibido antes del inicio de este registro. Cuenta como cobro del mes en que se recibió y en tu
              cuenta, aplicado a las cuotas de ese mes al liquidar el histórico; no es saldo a favor.
              {payment.month_total
                ? ' Es el total del mes por este método: no consta en cuántos pagos llegó ni en qué días, así que no se reembolsa ni se confirma; si el importe está mal, anúlalo e impórtalo de nuevo.'
                : ''}
            </p>
          </CardContent>
        </Card>
      ) : null}

      <div className="space-y-4">
        {/* 1 · What this payment is: the figures first, then how it arrived. */}
        <Card>
          <CardContent className="space-y-4">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3" data-testid="payment-figures">
              {/* Only the parts, and only when there are parts to show: the
                  total is the headline above and is never repeated here. */}
              {payment.extra_minor > 0 ? (
                <>
                  <div>
                    <dt className="text-xs text-muted">{isRefund ? 'Devuelto del pago' : 'Base'}</dt>
                    <dd className="text-md font-semibold">
                      <Money value={payment.amount_minor} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Extra voluntario</dt>
                    <dd className="text-md font-semibold" data-testid="payment-extra">
                      <Money value={payment.extra_minor} />
                    </dd>
                  </div>
                </>
              ) : null}
              <div>
                <dt className="text-xs text-muted">Método</dt>
                <dd className="text-sm font-medium">{payment.method ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Fecha</dt>
                <dd className="text-sm font-medium">{formatPaymentDate(payment, session.timezone, payment.date_precision === 'MONTH' ? 'long' : 'compact')}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Cuenta</dt>
                <dd className="text-sm font-medium">{payment.account ?? '—'}</dd>
              </div>
              {payment.reference ? (
                <div className="col-span-2 sm:col-span-3">
                  <dt className="text-xs text-muted">Referencia</dt>
                  <dd className="text-sm font-medium break-words">{payment.reference}</dd>
                </div>
              ) : null}
            </dl>
            {payment.date_precision === 'MONTH' ? (
              <p className="text-xs text-faint" data-testid="payment-date-precision">
                {DAY_UNKNOWN_NOTE}: se conoce el mes del cobro, no el día.
              </p>
            ) : null}
          </CardContent>
        </Card>

        <div className="min-w-0 space-y-4">
          {!isRefund ? (
            <Section title="Aplicación del pago">
              <dl className="grid grid-cols-2 gap-4 pb-3 sm:grid-cols-3" data-testid="payment-application">
                <div>
                  <dt className="text-xs text-muted">Asignado a cuotas</dt>
                  <dd className="text-md font-semibold text-positive">
                    <Money value={payment.allocated_minor} />
                  </dd>
                </div>
                {payment.unallocated_minor > 0 ? (
                  <div>
                    <dt className="text-xs text-muted">Disponible</dt>
                    <dd className="text-md font-semibold text-accent">
                      <Money value={payment.unallocated_minor} />
                    </dd>
                  </div>
                ) : null}
                {payment.refunded_minor + payment.extra_refunded_minor > 0 ? (
                  <div>
                    <dt className="text-xs text-muted">Reembolsado</dt>
                    <dd className="text-md font-semibold text-warning">
                      <Money value={payment.refunded_minor + payment.extra_refunded_minor} />
                      {payment.extra_refunded_minor > 0 ? (
                        <span className="block text-xs font-normal text-muted">
                          de ellos, extra: {formatMoney(payment.extra_refunded_minor)}
                        </span>
                      ) : null}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {live && !payment.historical ? (
                <ReallocatePanel
                  payment={payment}
                  weeks={weeks}
                  hasOpenConfirmation={confirmation.status === 'PENDING'}
                  hasSignedConfirmation={confirmation.status === 'CONFIRMED' && confirmation.matches_allocations !== false}
                />
              ) : null}
              {payment.allocations.length === 0 ? (
                <Card>
                  <CardContent>
                    <p className="text-sm text-muted">
                      {payment.historical
                        ? 'Un pago histórico solo se aplica a cuotas al liquidar el histórico.'
                        : 'Este pago no cubre ninguna cuota todavía. Usa «Cambiar reparto» para aplicarlo.'}
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <List>
                  {payment.allocations.map((allocation) => (
                    <InstallmentRow
                      key={allocation.billing_period_id}
                      installment={{
                        starts_on: allocation.starts_on,
                        ends_on: allocation.ends_on,
                        amount_due_minor: allocation.amount_due_minor,
                        allocated_minor: allocation.period_allocated_minor,
                        status:
                          allocation.period_allocated_minor > allocation.amount_due_minor
                            ? 'OVERPAID'
                            : allocation.period_allocated_minor === allocation.amount_due_minor
                              ? 'PAID'
                              : 'PARTIAL',
                      }}
                      today={today}
                      href={`/semanas/${allocation.billing_period_id}`}
                      trailing={
                        <span className="text-right">
                          <Money value={allocation.amount_minor} className="block text-sm font-semibold" />
                          <span className="block text-2xs text-faint">de este pago</span>
                        </span>
                      }
                    />
                  ))}
                </List>
              )}
            </Section>
          ) : null}

          {payment.refunds.length > 0 ? (
            <Section title="Reembolsos">
              <List>
                {payment.refunds.map((refund) => (
                  <Row
                    key={refund.id}
                    href={`/pagos/${refund.id}`}
                    title={
                      <span className="flex items-center gap-2">
                        <Money value={-(refund.amount_minor + refund.extra_minor)} colored />
                        {refund.extra_minor > 0 ? <span className="text-xs text-muted">extra {formatMoney(refund.extra_minor)}</span> : null}
                        {refund.status === 'VOIDED' ? <Badge>Anulado</Badge> : null}
                      </span>
                    }
                    subtitle={`${formatCompactDate(dateOnlyOf(refund.paid_at, session.timezone))}${refund.notes ? ` · ${refund.notes}` : ''}`}
                  />
                ))}
              </List>
            </Section>
          ) : null}

          {payment.notes ? (
            <Section title="Notas">
              <Card>
                <CardContent>
                  <p className="whitespace-pre-wrap text-sm">{payment.notes}</p>
                </CardContent>
              </Card>
            </Section>
          ) : null}

          {/* 3 · The client's signature, before the evidence it is signed against. */}
          {!isRefund && live ? (
            <Section title="Confirmación del cliente" id="confirmacion" className="scroll-mt-20">
              <ConfirmationBlock
                paymentId={payment.id}
                state={confirmation}
                timezone={session.timezone}
                canRequest={payment.allocations.length > 0}
              />
            </Section>
          ) : null}

          {/* 4 · El recibo que el cliente puede recibir por un enlace. */}
          {receiptLink && !isRefund ? <ShareReceipt paymentId={payment.id} link={receiptLink} /> : null}

          {/* 5 · Comprobantes. */}
          <Card>
            <CardContent>
              <AttachmentPanel
                entityType="PAYMENT"
                entityId={payment.id}
                attachments={attachments}
                returnPath={returnPath}
                canShare={!isRefund}
                title="Comprobantes"
              />
            </CardContent>
          </Card>

          {/* 5 · Historial: only what happened, in order. */}
          <Section title="Historial">
            <Card>
              <CardContent>
                {payment.timeline.length === 0 ? (
                  <p className="text-sm text-muted">Sin eventos registrados.</p>
                ) : (
                  <ol className="relative space-y-3 border-l border-border pl-4" data-testid="payment-timeline">
                    {payment.timeline.map((event, index) => {
                      const text = describePaymentEvent(event);
                      if (!text) return null;
                      return (
                        <li key={`${event.at}-${index}`} className="relative text-sm">
                          <span className="absolute -left-[21px] top-1.5 size-2.5 rounded-full bg-accent ring-4 ring-surface" aria-hidden />
                          <p className="font-medium">{text}</p>
                          <time className="text-xs text-faint" dateTime={event.at}>
                            {formatDateTime(event.at, session.timezone)}
                          </time>
                        </li>
                      );
                    })}
                  </ol>
                )}
                <p className="mt-3 flex items-center gap-1 text-2xs text-faint">
                  <History aria-hidden className="size-3" />
                  Solo hechos registrados; nada se infiere.
                </p>
              </CardContent>
            </Card>
          </Section>

          {/* 6 · The actions with consequences, apart and last. */}
          {live ? (
            <ActionZone
              title="Zona de acciones"
              description="Estas acciones cambian el dinero registrado. Cada una pide confirmación."
            >
              <PaymentActions
                paymentId={payment.id}
                kind={payment.kind}
                amountMinor={payment.amount_minor}
                refundableMinor={refundable}
                extraMinor={payment.extra_minor}
                extraRefundableMinor={extraRefundable}
                today={today}
                canVoid={isRefund || (payment.refunded_minor === 0 && payment.extra_refunded_minor === 0)}
                canRefund={!isRefund && !payment.month_total}
                refundKey={randomUUID()}
                voidKey={randomUUID()}
              />
            </ActionZone>
          ) : null}
        </div>
      </div>
    </PageContainer>
  );
}
