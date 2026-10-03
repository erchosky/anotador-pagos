import Link from 'next/link';
import { ArrowLeft, Download, FileText, PenLine, ReceiptText, RotateCcw, ShieldCheck } from 'lucide-react';
import { DAY_UNKNOWN_NOTE, dateOnlyOf, formatCompactDate, formatPaymentDate, formatShortDate, formatWeekRange } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import { Badge, Button, Card, CardContent, List, Money, PageContainer, Row, Section } from '@/shared/ui';
import type { ClientPaymentDetail } from '../queries';
import type { ClientPaymentAttachment } from '@/modules/attachments/queries';
import { formatBytes } from '@/modules/attachments/format';
import { clientPaymentTimeline } from '../timeline';
import { methodLabel, PaymentStatusBadge } from './payment-status';

/**
 * One payment, and everything that ever happened to it.
 *
 * The order is the order of the questions: what it was, what it covered, what
 * I signed, what happened afterwards. The signature block quotes the stored
 * text rather than rebuilding the sentence, because the stored text is what was
 * actually agreed to and a template can change underneath it.
 */
export function ClientPaymentDetailView({
  payment,
  receipts = [],
  timezone,
  confirmationPath,
}: {
  payment: ClientPaymentDetail;
  /** Receipts the OWNER chose to share on this payment (§13.3). */
  receipts?: ClientPaymentAttachment[];
  timezone: string;
  /** Where the CTA goes, when there is a signature outstanding. */
  confirmationPath: string | null;
}) {
  const netMinor = payment.amount_minor - payment.refunded_minor;
  const timeline = clientPaymentTimeline(payment, timezone);

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/cliente/pagos">
            <ArrowLeft aria-hidden />
            Pagos
          </Link>
        </Button>
      </div>

      {/* The total is the headline and its label sits above it; the parts go
          below, so the figure is never printed twice. The signed confirmation
          further down keeps its own base/extra/total on purpose: that is the
          snapshot of what was agreed, which may legitimately differ from the
          payment as it stands today, and it is evidence, not a repeat. */}
      <header className="pb-4">
        <p className="text-xs font-medium uppercase tracking-wide text-muted">Total entregado</p>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <Money
            value={payment.amount_minor + payment.extra_minor}
            className={
              payment.is_voided ? 'text-2xl font-semibold text-muted line-through' : 'text-2xl font-semibold'
            }
          />
          <span className="text-sm text-muted">{methodLabel(payment.method_code, payment.method_name)}</span>
        </div>
        <p className="mt-1 text-sm text-muted">
          {formatPaymentDate(payment, timezone)}
          {payment.date_precision === 'MONTH' ? <span className="text-faint"> · {DAY_UNKNOWN_NOTE}</span> : null}
        </p>
        {payment.extra_minor > 0 ? (
          <dl className="mt-2 grid w-fit grid-cols-[auto_auto] gap-x-4 gap-y-0.5 text-sm" data-testid="client-payment-extra">
            <dt className="text-muted">Pago base</dt>
            <dd className="text-right font-medium">
              <Money value={payment.amount_minor} />
            </dd>
            <dt className="text-muted">Extra añadido</dt>
            <dd className="text-right font-medium">
              <Money value={payment.extra_minor} />
            </dd>
          </dl>
        ) : null}
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <PaymentStatusBadge status={payment.status} />
          {payment.refunded_minor > 0 ? (
            <Badge tone="neutral">
              Quedan <Money value={netMinor} />
            </Badge>
          ) : null}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {/* El recibo, sin necesitar que nadie le pase un enlace. */}
          <Button asChild variant="secondary" size="sm">
            <Link href={`/cliente/pagos/${payment.id}/recibo`}>
              <ReceiptText aria-hidden />
              Ver recibo
            </Link>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <a href={`/api/exportar/expediente?pago=${payment.id}`}>
              <Download aria-hidden />
              Descargar expediente
            </a>
          </Button>
        </div>
      </header>

      {confirmationPath ? (
        <Card className="border-accent/40 bg-accent-soft">
          <CardContent className="space-y-3">
            <p className="text-sm font-medium">Este pago está pendiente de tu confirmación.</p>
            <p className="text-sm text-muted">
              Revisarás el importe, el método y las cuotas que cubre, y firmarás con el dedo o el ratón.
            </p>
            <Button asChild block>
              <Link href={confirmationPath as never}>
                <PenLine aria-hidden />
                Revisar y confirmar pago
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Section title="Cuotas que cubre">
        {payment.weeks.length === 0 ? (
          <Card>
            <CardContent>
              <p className="text-sm text-muted">
                {payment.month_total
                  ? 'Total de ese mes por este método, anterior al inicio de este registro: cuenta en tu historial, pero no consta en cuántos pagos llegó.'
                  : payment.historical
                  ? 'Pago anterior al inicio de este registro: cuenta en tu historial.'
                  : 'Este pago todavía no está aplicado a ninguna cuota. Quedará como saldo a tu favor hasta que se asigne.'}
              </p>
            </CardContent>
          </Card>
        ) : (
          <List>
            {payment.weeks.map((week) => (
              <Row
                key={week.billing_period_id}
                title={formatWeekRange(week)}
                subtitle={
                  week.allocated_minor === week.amount_due_minor ? (
                    'Cuota cubierta por completo'
                  ) : (
                    <>
                      Parte de la cuota · importe de la cuota <Money value={week.amount_due_minor} />
                    </>
                  )
                }
                trailing={<Money value={week.allocated_minor} className="text-sm font-semibold" />}
              />
            ))}
          </List>
        )}
      </Section>

      {payment.signatures.length > 0 ? (
        <Section title={payment.signatures.length === 1 ? 'Tu confirmación' : 'Tus confirmaciones'}>
          <div className="space-y-3">
            {payment.signatures.map((signature) => (
              <Card key={signature.id}>
                <CardContent className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <p className="flex items-center gap-2 text-sm font-medium">
                      <ShieldCheck aria-hidden className="size-4 text-positive" />
                      Firmado el {formatShortDate(dateOnlyOf(signature.confirmed_at, timezone))}
                    </p>
                    {signature.request_revoked_at ? (
                      <Badge tone="neutral">Ya no vigente</Badge>
                    ) : signature.matches_allocations === false ? (
                      <Badge tone="warning">De un reparto anterior</Badge>
                    ) : (
                      <Badge tone="positive">Vigente</Badge>
                    )}
                  </div>

                  {/* The stored sentence, verbatim. Not rebuilt from a template:
                      what was signed is what was signed. */}
                  <blockquote className="border-l-2 border-border pl-3 text-sm text-text">
                    {signature.statement_text}
                  </blockquote>

                  <dl className="grid w-fit grid-cols-[auto_auto] gap-x-4 gap-y-0.5 text-xs" data-testid="signature-amounts">
                    <dt className="text-muted">Pago base</dt>
                    <dd className="text-right font-medium">
                      <Money value={signature.base_amount_minor} />
                    </dd>
                    <dt className="text-muted">Extra añadido</dt>
                    <dd className="text-right font-medium">{signature.extra_minor > 0 ? <Money value={signature.extra_minor} /> : '—'}</dd>
                    <dt className="font-semibold">Total</dt>
                    <dd className="text-right font-semibold">
                      <Money value={signature.total_minor} />
                    </dd>
                  </dl>

                  {signature.request_revoked_at ? (
                    <p className="text-xs text-muted">
                      Después de esta firma se modificó el pago, así que se pidió una confirmación nueva. Lo que
                      firmaste aquí se conserva tal cual.
                    </p>
                  ) : signature.matches_allocations === false ? (
                    <p className="text-xs text-muted">
                      Después de esta firma cambiaron las cuotas que cubre el pago. Lo que firmaste se conserva
                      tal cual y corresponde al reparto de entonces, no al actual.
                    </p>
                  ) : null}
                </CardContent>
              </Card>
            ))}
          </div>
        </Section>
      ) : null}

      {receipts.length > 0 ? (
        <Section title="Comprobantes">
          <List>
            {receipts.map((file) => (
              <li key={file.attachment_id} className="flex items-center gap-3 px-4 py-3">
                {file.mime_type.startsWith('image/') && file.url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={file.url} alt="" className="size-12 shrink-0 rounded-sm object-cover" />
                ) : (
                  <span className="flex size-12 shrink-0 items-center justify-center rounded-sm bg-surface-muted">
                    <FileText aria-hidden className="size-5 text-muted" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{file.original_filename}</p>
                  <p className="text-xs text-muted tabular">{formatBytes(file.size_bytes)}</p>
                </div>
                {file.url ? (
                  <Button asChild variant="ghost" size="icon" aria-label={`Abrir ${file.original_filename}`}>
                    <a href={file.url} target="_blank" rel="noreferrer">
                      <Download aria-hidden />
                    </a>
                  </Button>
                ) : null}
              </li>
            ))}
          </List>
        </Section>
      ) : null}

      <Section title="Qué ha pasado con este pago">
        <Card>
          <CardContent>
            <ol className="relative space-y-3 border-l border-border pl-4" data-testid="client-payment-timeline">
              {timeline.map((event, index) => (
                <li key={index} className="relative text-sm">
                  <span className="absolute -left-[21px] top-1.5 size-2.5 rounded-full bg-accent ring-4 ring-surface" aria-hidden />
                  <p className="font-medium">{event.text}</p>
                  <p className="text-xs text-faint">{event.when}</p>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </Section>

      {payment.refunds.length > 0 ? (
        <Section title="Devoluciones">
          <List>
            {payment.refunds.map((refund) => (
              <Row
                key={refund.id}
                leading={<RotateCcw aria-hidden />}
                title={
                  <>
                    <Money value={refund.amount_minor + refund.extra_minor} /> devueltos
                    {refund.extra_minor > 0 ? <span className="text-muted"> (de ellos, {formatMoney(refund.extra_minor)} de extra)</span> : null}
                  </>
                }
                subtitle={formatCompactDate(dateOnlyOf(refund.refunded_at, timezone))}
              />
            ))}
          </List>
          <Card className="mt-3">
            <CardContent>
              <p className="text-sm text-muted">
                La devolución es un hecho posterior: no cambia lo que confirmaste en su momento, que sigue arriba
                tal como lo firmaste.
              </p>
            </CardContent>
          </Card>
        </Section>
      ) : null}

      {payment.is_voided ? (
        <Card className="mt-4">
          <CardContent>
            <p className="text-sm text-muted">
              Este pago se anuló. Se conserva en tu historial porque ocurrió, pero ya no cuenta como cobrado.
            </p>
          </CardContent>
        </Card>
      ) : null}
    </PageContainer>
  );
}
