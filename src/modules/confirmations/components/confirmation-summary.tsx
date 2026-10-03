import { dateOnlyOf, formatCompactDate, formatShortDate, formatWeekRange } from '@/shared/dates';
import { Card, CardContent, Money } from '@/shared/ui';
import type { ConfirmationLine } from '../queries';

/**
 * The figures being acknowledged, laid out the same way wherever they appear:
 * the CLIENT before signing, and the OWNER afterwards.
 */
export function ConfirmationSummary({
  amountMinor,
  method,
  paidAt,
  lines,
  timezone,
  extraMinor = 0,
}: {
  amountMinor: number;
  method: string | null;
  paidAt: string;
  lines: ConfirmationLine[];
  timezone: string;
  /** The voluntary extra signed with the confirmation (0054); shown apart from the payment. */
  extraMinor?: number;
}) {
  const allocated = lines.reduce((sum, line) => sum + line.allocated_amount_minor, 0);
  const unallocated = amountMinor - allocated;

  return (
    <Card>
      <CardContent className="space-y-4">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted">{extraMinor > 0 ? 'Pago base' : 'Pago recibido'}</p>
          <Money value={amountMinor} className="block text-2xl font-semibold leading-tight" data-testid="summary-base" />
          {extraMinor > 0 ? (
            <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-sm" data-testid="summary-extra">
              <dt className="text-muted">Extra añadido</dt>
              <dd className="text-right font-medium">
                <Money value={extraMinor} />
              </dd>
              <dt className="font-semibold">Total</dt>
              <dd className="text-right font-semibold">
                <Money value={amountMinor + extraMinor} />
              </dd>
            </dl>
          ) : null}
        </div>

        <div className="grid grid-cols-2 gap-3 border-t border-border pt-3">
          <div>
            <p className="text-xs text-muted">Método</p>
            <p className="text-sm font-medium">{method ?? 'Sin especificar'}</p>
          </div>
          <div>
            <p className="text-xs text-muted">Fecha</p>
            <p className="text-sm font-medium">{formatCompactDate(dateOnlyOf(paidAt, timezone))}</p>
          </div>
        </div>

        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-xs uppercase tracking-wide text-muted">Aplicado a</p>

          <ul className="space-y-2">
            {lines.map((line) => {
              // A partial payment covers part of the installment; saying so here is
              // what stops "confirmed" from reading as "installment paid in full" (§28).
              const partial = line.allocated_amount_minor < line.period_amount_due_minor;
              return (
                <li key={line.billing_period_id} className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">
                      {formatWeekRange({ starts_on: line.starts_on, ends_on: line.ends_on })}
                    </span>
                    <span className="block text-xs text-muted">
                      {formatShortDate(line.starts_on)} – {formatShortDate(line.ends_on)}
                      {partial ? (
                        <>
                          {' · '}parte de <Money value={line.period_amount_due_minor} />
                        </>
                      ) : null}
                    </span>
                  </span>
                  <Money value={line.allocated_amount_minor} className="shrink-0 text-sm font-semibold" />
                </li>
              );
            })}
          </ul>

          {unallocated > 0 ? (
            <p className="border-t border-border pt-2 text-xs text-muted">
              El resto del pago, <Money value={unallocated} />, todavía no está aplicado a ninguna cuota.
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
