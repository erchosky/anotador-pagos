'use client';

import { useActionState, useEffect, useMemo, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { formatWeekRange } from '@/shared/dates';
import { Button, Card, CardContent, ConfirmDialog, Money, MoneyInput, Textarea, cn, useActionOutcome } from '@/shared/ui';
import { reallocatePaymentAction } from '../actions';
import type { PaymentDetail, ReallocatableWeek } from '../queries';

function Submit({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending || disabled}>
      {pending ? 'Guardando…' : 'Guardar reparto'}
    </Button>
  );
}

/**
 * Changes which weeks a payment covers (§12). Amounts are typed or filled with
 * "Todo"; the totals update as they change; the save goes through one RPC that
 * reverses the old allocations and writes the new ones in a single
 * transaction, with before, after, who, when and why in the audit trail.
 *
 * Overpaying a week on purpose is allowed, but said out loud first (§3).
 */
export function ReallocatePanel({
  payment,
  weeks,
  hasOpenConfirmation,
  hasSignedConfirmation,
}: {
  payment: PaymentDetail;
  weeks: ReallocatableWeek[];
  hasOpenConfirmation: boolean;
  hasSignedConfirmation: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, number>>(() =>
    Object.fromEntries(payment.allocations.map((a) => [a.billing_period_id, a.amount_minor])),
  );
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [state, action] = useActionState(reallocatePaymentAction, { status: 'idle' as const });

  useActionOutcome(state, (result) => {
    if (result.status === 'success') {
      setOpen(false);
      setConfirming(false);
    }
  });
  useEffect(() => {
    if (state.status === 'error') toast.error(state.message);
    if (state.status === 'success') {
      const { confirmation_requests_revoked: revoked, signed_confirmations_superseded: superseded } = state.data;
      toast.success(
        revoked > 0
          ? 'Reparto actualizado. La solicitud de confirmación pendiente se ha retirado.'
          : superseded > 0
            ? 'Reparto actualizado. La firma anterior queda como histórico de un reparto previo.'
            : 'Reparto actualizado.',
      );
    }
  }, [state]);

  const available = payment.amount_minor - payment.refunded_minor;
  const total = useMemo(() => Object.values(amounts).reduce((sum, v) => sum + v, 0), [amounts]);
  const remaining = available - total;
  const overpaid = weeks
    .map((week) => ({ week, excess: (amounts[week.id] ?? 0) + week.others_allocated_minor - week.amount_due_minor }))
    .filter((entry) => entry.excess > 0 && (amounts[entry.week.id] ?? 0) > 0);
  const unchanged =
    payment.allocations.length === Object.values(amounts).filter((v) => v > 0).length &&
    payment.allocations.every((a) => amounts[a.billing_period_id] === a.amount_minor);
  const valid = remaining >= 0 && !unchanged;

  const allocationsField = JSON.stringify(
    Object.entries(amounts)
      .filter(([, value]) => value > 0)
      .map(([billing_period_id, amount_minor]) => ({ billing_period_id, amount_minor })),
  );

  if (!open) {
    return (
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <SlidersHorizontal aria-hidden />
        Cambiar reparto
      </Button>
    );
  }

  return (
    <Card data-testid="reallocate-panel">
      <CardContent>
        <form
          id="reallocate-form"
          action={action}
          className="space-y-4"
          onSubmit={(event) => {
            if ((overpaid.length > 0 || hasOpenConfirmation || hasSignedConfirmation) && !confirming) {
              event.preventDefault();
              setConfirming(true);
            }
          }}
        >
          <input type="hidden" name="paymentId" value={payment.id} />
          <input type="hidden" name="allocations" value={allocationsField} />
          <input type="hidden" name="reason" value={reason} />

          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-muted">Importe del pago</dt>
              <dd className="font-semibold">
                <Money value={payment.amount_minor} />
              </dd>
            </div>
            <div>
              <dt className="text-muted">Reembolsado</dt>
              <dd className="font-semibold">
                <Money value={payment.refunded_minor} />
              </dd>
            </div>
            <div>
              <dt className="text-muted">Asignado</dt>
              <dd className="font-semibold">
                <Money value={total} />
              </dd>
            </div>
            <div>
              <dt className="text-muted">Disponible</dt>
              <dd className={cn('font-semibold', remaining < 0 ? 'text-danger' : remaining > 0 ? 'text-accent' : 'text-muted')}>
                <Money value={remaining} />
              </dd>
            </div>
          </dl>

          <ul className="divide-y divide-border">
            {weeks.map((week) => {
              const value = amounts[week.id] ?? 0;
              const pendingOnWeek = Math.max(week.amount_due_minor - week.others_allocated_minor, 0);
              const excess = value + week.others_allocated_minor - week.amount_due_minor;
              return (
                <li key={week.id} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{formatWeekRange(week)}</p>
                    <p className="text-xs text-muted">
                      debe <Money value={week.amount_due_minor} />
                      {week.others_allocated_minor > 0 ? (
                        <>
                          {' · '}otros pagos <Money value={week.others_allocated_minor} />
                        </>
                      ) : null}
                      {' · '}pendiente <Money value={pendingOnWeek} />
                    </p>
                    {value > 0 && excess > 0 ? (
                      <p className="text-xs text-info">
                        Quedará sobrepagada en <Money value={excess} />.
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        setAmounts((current) => ({ ...current, [week.id]: Math.min(pendingOnWeek, Math.max(remaining + value, 0)) }))
                      }
                      aria-label={`Cubrir lo pendiente de la cuota ${formatWeekRange(week)}`}
                    >
                      Todo
                    </Button>
                    <div className="w-32">
                      <MoneyInput
                        value={value > 0 ? value : null}
                        onValueChange={(next) => setAmounts((current) => ({ ...current, [week.id]: next ?? 0 }))}
                        aria-label={`Importe para la cuota ${formatWeekRange(week)}`}
                      />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          {remaining < 0 ? (
            <p role="alert" className="flex items-center gap-1.5 text-sm text-danger">
              <TriangleAlert aria-hidden className="size-4" />
              Has asignado <Money value={-remaining} /> más de lo disponible en este pago.
            </p>
          ) : null}

          <Textarea
            aria-label="Motivo del cambio (opcional)"
            placeholder="Motivo del cambio (opcional)"
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />

          <div className="flex flex-wrap gap-2">
            <Submit disabled={!valid} />
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
          </div>
        </form>

        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title="Confirmar el nuevo reparto"
          confirmLabel="Guardar reparto"
          confirmVariant="primary"
          form="reallocate-form"
        >
          {overpaid.map(({ week, excess }) => (
            <dl key={week.id} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded-sm bg-surface-muted px-3 py-2 text-sm">
              <dt className="col-span-2 font-medium">{formatWeekRange(week)}</dt>
              <dt className="text-muted">Pendiente de esta cuota</dt>
              <dd>
                <Money value={Math.max(week.amount_due_minor - week.others_allocated_minor, 0)} />
              </dd>
              <dt className="text-muted">Estás asignando</dt>
              <dd>
                <Money value={amounts[week.id] ?? 0} />
              </dd>
              <dt className="text-muted">Quedará sobrepagada en</dt>
              <dd className="font-semibold text-info">
                <Money value={excess} />
              </dd>
            </dl>
          ))}
          {hasOpenConfirmation ? (
            <p className="text-sm text-muted">
              Hay una solicitud de confirmación pendiente sobre el reparto actual: se retirará, y podrás pedir otra
              con el nuevo reparto.
            </p>
          ) : null}
          {hasSignedConfirmation ? (
            <p className="text-sm text-muted">
              El cliente firmó el reparto actual. La firma se conserva como histórico, marcada como de un reparto
              anterior; nunca se presentará como confirmación del nuevo.
            </p>
          ) : null}
        </ConfirmDialog>
      </CardContent>
    </Card>
  );
}
