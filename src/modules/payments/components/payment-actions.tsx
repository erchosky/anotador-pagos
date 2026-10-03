'use client';

import { useActionState, useEffect, useState } from 'react';
import { Ban, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { formatMoney } from '@/shared/money';
import { Button, ConfirmDialog, Field, Input, Money, MoneyInput, Textarea, useActionOutcome } from '@/shared/ui';
import { recordRefundAction, voidPaymentAction } from '../actions';

/**
 * Refund and void (§24.6, §32.3). Both open a modal that names the amount and
 * says what will actually happen to the money, with the dangerous button last.
 */
export function PaymentActions({
  paymentId,
  kind,
  amountMinor,
  refundableMinor,
  extraMinor = 0,
  extraRefundableMinor = 0,
  today,
  canVoid,
  canRefund = true,
  refundKey,
  voidKey,
}: {
  paymentId: string;
  kind: 'PAYMENT' | 'REFUND';
  amountMinor: number;
  refundableMinor: number;
  /** The voluntary extra the CLIENT signed (0054), and how much of it is still returnable. */
  extraMinor?: number;
  extraRefundableMinor?: number;
  today: string;
  canVoid: boolean;
  /** False for a historical month total: there is no individual payment to refund (0043). */
  canRefund?: boolean;
  refundKey: string;
  voidKey: string;
}) {
  const [mode, setMode] = useState<'none' | 'refund' | 'void'>('none');
  const [amount, setAmount] = useState<number | null>(refundableMinor);
  const [extraRefund, setExtraRefund] = useState<number | null>(0);
  const refundTotal = (amount ?? 0) + (extraRefund ?? 0);
  const refundValid =
    (amount ?? 0) >= 0 && (amount ?? 0) <= refundableMinor && (extraRefund ?? 0) >= 0 && (extraRefund ?? 0) <= extraRefundableMinor && refundTotal > 0;
  const [refundState, refund] = useActionState(recordRefundAction, { status: 'idle' as const });
  const [voidState, voidPayment] = useActionState(voidPaymentAction, { status: 'idle' as const });

  useActionOutcome(refundState, (result) => {
    if (result.status === 'success') setMode('none');
  });
  useActionOutcome(voidState, (result) => {
    if (result.status === 'success') setMode('none');
  });

  useEffect(() => {
    if (refundState.status === 'success') toast.success('Reembolso registrado');
    if (refundState.status === 'error') toast.error(refundState.message);
  }, [refundState]);

  useEffect(() => {
    if (voidState.status === 'success') toast.success(kind === 'REFUND' ? 'Reembolso anulado' : 'Pago anulado');
    if (voidState.status === 'error') toast.error(voidState.message);
  }, [voidState, kind]);

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {kind === 'PAYMENT' && canRefund && refundableMinor + extraRefundableMinor > 0 ? (
          <Button variant="secondary" size="sm" onClick={() => setMode('refund')}>
            <RotateCcw aria-hidden />
            <span>
              Reembolsar · hasta <Money value={refundableMinor + extraRefundableMinor} />
            </span>
          </Button>
        ) : null}
        {canVoid ? (
          <Button variant="ghost" size="sm" className="text-danger hover:text-danger" onClick={() => setMode('void')}>
            <Ban aria-hidden />
            {kind === 'REFUND' ? 'Anular reembolso' : 'Anular pago'}
          </Button>
        ) : null}
      </div>

      <ConfirmDialog
        open={mode === 'refund'}
        onOpenChange={(open) => setMode(open ? 'refund' : 'none')}
        title="Reembolsar al cliente"
        description={
          extraMinor > 0
            ? 'Se crea un reembolso enlazado a este pago. Indica por separado qué parte del pago base y qué parte del extra devuelves: el base sale primero del saldo sin asignar y después de las cuotas más recientes; el extra nunca tocó ninguna cuota. El pago original se conserva.'
            : 'Se crea un reembolso enlazado a este pago. Sale primero del saldo sin asignar; lo que falte se retira de las cuotas más recientes, que dejan de estar cubiertas. El pago original se conserva.'
        }
        confirmLabel={refundTotal > 0 ? `Reembolsar ${formatMoney(refundTotal)}` : 'Reembolsar'}
        form="refund-form"
      >
        <form id="refund-form" action={refund} className="space-y-3">
          <input type="hidden" name="paymentId" value={paymentId} />
          <input type="hidden" name="amountMinor" value={amount ?? 0} />
          <input type="hidden" name="extraMinor" value={extraRefund ?? 0} />
          <input type="hidden" name="idempotencyKey" value={refundKey} />
          <Field label={extraMinor > 0 ? 'Del pago base' : 'Importe a devolver'} required hint={`Máximo ${formatMoney(refundableMinor)}`}>
            {(props) => <MoneyInput {...props} value={amount} onValueChange={setAmount} data-testid="refund-base" />}
          </Field>
          {extraMinor > 0 ? (
            <Field label="Del extra" hint={`Máximo ${formatMoney(extraRefundableMinor)}`}>
              {(props) => <MoneyInput {...props} value={extraRefund} onValueChange={setExtraRefund} data-testid="refund-extra" />}
            </Field>
          ) : null}
          <Field label="Fecha" required>
            {(props) => <Input {...props} name="refundedOn" type="date" defaultValue={today} max={today} required />}
          </Field>
          <Field label="Motivo">{(props) => <Textarea {...props} name="reason" rows={2} maxLength={500} />}</Field>
          {amount !== null && amount > refundableMinor ? (
            <p role="alert" className="text-xs text-danger">
              Del pago base solo puedes devolver hasta {formatMoney(refundableMinor)}.
            </p>
          ) : null}
          {extraRefund !== null && extraRefund > extraRefundableMinor ? (
            <p role="alert" className="text-xs text-danger">
              Del extra solo puedes devolver hasta {formatMoney(extraRefundableMinor)}.
            </p>
          ) : null}
          {!refundValid && refundTotal === 0 ? <p className="text-xs text-muted">Indica cuánto devuelves.</p> : null}
        </form>
      </ConfirmDialog>

      <ConfirmDialog
        open={mode === 'void'}
        onOpenChange={(open) => setMode(open ? 'void' : 'none')}
        title={kind === 'REFUND' ? `Anular el reembolso de ${formatMoney(amountMinor + extraMinor)}` : `Anular el pago de ${formatMoney(amountMinor + extraMinor)}`}
        description={
          kind === 'REFUND'
            ? 'El reembolso no llegó a hacerse: las cuotas que descubrió vuelven a quedar cubiertas, el dinero vuelve a la cuenta y el registro se conserva marcado como anulado.'
            : `El pago no llegó a producirse: se deshacen sus asignaciones a cuotas, el ingreso en tu cuenta${extraMinor > 0 ? ', el extra' : ''} y su origen de fondos, y se retira cualquier confirmación pendiente. El registro se conserva marcado como anulado.`
        }
        confirmLabel={kind === 'REFUND' ? 'Anular reembolso' : 'Anular pago'}
        form="void-form"
      >
        <form id="void-form" action={voidPayment} className="space-y-3">
          <input type="hidden" name="paymentId" value={paymentId} />
          <input type="hidden" name="idempotencyKey" value={voidKey} />
          <Field label="Motivo">{(props) => <Textarea {...props} name="reason" rows={2} maxLength={500} />}</Field>
        </form>
      </ConfirmDialog>
    </>
  );
}
