import { CheckCircle2, Ban } from 'lucide-react';
import { formatLongDate, formatWeekRange } from '@/shared/dates';
import { Badge, Card, CardContent, Money } from '@/shared/ui';
import type { Receipt } from '../queries';

/**
 * The receipt, as a person reads it.
 *
 * One column, one protagonist figure, and the rest as its caption — the same
 * shape the payment screens use, cut down to what a receipt has to prove:
 * how much, how, when, for which installments, and whether it was signed.
 * It renders the same on the public page and inside the CLIENT's session,
 * because both are handed the same object.
 */
export function ReceiptView({ receipt }: { receipt: Receipt }) {
  const hasExtra = receipt.extra_minor > 0;
  const refunded = receipt.refunded_minor > 0;

  return (
    <article className="space-y-4">
      <header className="space-y-1 text-center">
        <p className="text-xs font-medium uppercase tracking-wide text-muted">Recibo</p>
        <Money
          value={receipt.total_minor}
          className={receipt.voided ? 'block text-4xl font-semibold leading-none tracking-tight line-through opacity-60' : 'block text-4xl font-semibold leading-none tracking-tight'}
        />
        <p className="text-sm text-muted">{formatLongDate(receipt.paid_on)}</p>
      </header>

      <div className="flex flex-wrap justify-center gap-1.5">
        {receipt.voided ? (
          <Badge tone="danger" className="gap-1">
            <Ban aria-hidden className="size-3.5" />
            Anulado
          </Badge>
        ) : null}
        {receipt.confirmed ? (
          <Badge tone="positive" className="gap-1">
            <CheckCircle2 aria-hidden className="size-3.5" />
            Firmado{receipt.confirmed_on ? ` el ${formatLongDate(receipt.confirmed_on)}` : ''}
          </Badge>
        ) : (
          <Badge tone="neutral">Sin firmar</Badge>
        )}
      </div>

      <Card>
        <CardContent>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
            {hasExtra ? (
              <>
                <dt className="text-muted">Base</dt>
                <dd className="text-right font-medium">
                  <Money value={receipt.base_minor} />
                </dd>
                <dt className="text-muted">Extra voluntario</dt>
                <dd className="text-right font-medium">
                  <Money value={receipt.extra_minor} />
                </dd>
              </>
            ) : null}
            <dt className="text-muted">Método</dt>
            <dd className="text-right font-medium">{receipt.method}</dd>
            {refunded ? (
              <>
                <dt className="text-muted">Reembolsado</dt>
                <dd className="text-right font-medium text-warning">
                  <Money value={receipt.refunded_minor} />
                </dd>
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      {receipt.installments.length > 0 ? (
        <section className="space-y-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
            {receipt.installments.length === 1 ? 'Cuota que cubre' : 'Cuotas que cubre'}
          </h2>
          <Card>
            <CardContent className="divide-y divide-border p-0">
              {receipt.installments.map((installment) => (
                <div
                  key={`${installment.starts_on}-${installment.ends_on}`}
                  className="flex items-baseline justify-between gap-3 px-4 py-3 text-sm"
                >
                  <span>
                    {formatWeekRange(installment)}
                    {(installment.cancelled_days ?? []).map((days) => (
                      <span key={`${days.from}-${days.to}`} className="block text-xs text-muted">
                        {days.from === days.to
                          ? `Día ${Number(days.from.slice(8, 10))}`
                          : `Días ${formatWeekRange({ starts_on: days.from, ends_on: days.to })}`}
                        {' · '}
                        <Money value={days.amount_minor} /> no cobrados
                      </span>
                    ))}
                  </span>
                  <Money value={installment.amount_minor} className="font-medium" />
                </div>
              ))}
            </CardContent>
          </Card>
        </section>
      ) : null}

      <p className="pt-2 text-center text-xs text-faint">
        Este recibo es sólo de consulta. No muestra ningún otro pago.
      </p>
    </article>
  );
}
