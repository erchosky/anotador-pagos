'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Flag, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { endOfMonth, formatFullDate, formatLongDate, formatWeekRange, installmentOf } from '@/shared/dates';
import { Button, Card, CardContent, Chip, ChipRow, DateInWords, Field, Input, Money, Textarea, useActionOutcome } from '@/shared/ui';
import { endAgreementAction, previewSettlement, reopenAgreementAction, type Settlement } from '../actions';
import type { AgreementView } from '../queries';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

/**
 * Ending the agreement (0060): pick the last day — always the end of an
 * installment — read the settlement, confirm. Undoable: reopening brings back
 * what the end voided.
 */
export function AgreementEnd({ agreement }: { agreement: AgreementView }) {
  const [endState, end] = useActionState(endAgreementAction, { status: 'idle' as const });
  const [reopenState, reopen] = useActionState(reopenAgreementAction, { status: 'idle' as const });
  const [open, setOpen] = useState(false);
  const [endsOn, setEndsOn] = useState(installmentOf(agreement.today).ends_on);
  const [result, setResult] = useState<{ key: string; value: Awaited<ReturnType<typeof previewSettlement>> } | null>(null);
  const latest = useRef(0);

  useActionOutcome(endState, (state) => {
    if (state.status === 'success') setOpen(false);
  });
  useEffect(() => {
    if (endState.status === 'success') toast.success('Acuerdo finalizado');
    if (endState.status === 'error') toast.error(endState.message);
  }, [endState]);
  useEffect(() => {
    if (reopenState.status === 'success') toast.success('Acuerdo reabierto');
    if (reopenState.status === 'error') toast.error(reopenState.message);
  }, [reopenState]);

  useEffect(() => {
    if (!open || !endsOn) return;
    const ticket = ++latest.current;
    void previewSettlement(agreement.id, endsOn).then((value) => {
      if (ticket === latest.current) setResult({ key: endsOn, value });
    });
  }, [open, endsOn, agreement.id]);

  if (agreement.ended_at && agreement.ends_on) {
    return (
      <Card>
        <CardContent className="space-y-3">
          <p className="text-sm">
            Finalizado: el último día fue el <strong>{formatLongDate(agreement.ends_on)}</strong>.
            {agreement.end_reason ? ` Motivo: «${agreement.end_reason}».` : ''}
          </p>
          <p className="text-xs text-muted">No se generan más cuotas. Lo que quedara por cobrar sigue en Cuotas y en el calendario.</p>
          <form action={reopen}>
            <input type="hidden" name="agreementId" value={agreement.id} />
            <Button type="submit" variant="secondary" size="sm">
              <RotateCcw aria-hidden />
              <Pending idle="Reabrir el acuerdo" busy="Reabriendo…" />
            </Button>
          </form>
        </CardContent>
      </Card>
    );
  }

  if (!open) {
    return (
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <Flag aria-hidden />
        Finalizar el acuerdo
      </Button>
    );
  }

  const settlement: Settlement | null = result?.key === endsOn && result.value.ok ? result.value.settlement : null;
  const error = result?.key === endsOn && !result.value.ok ? result.value.message : null;
  const thisInstallment = installmentOf(agreement.today).ends_on;
  const thisMonth = endOfMonth(agreement.today);

  return (
    <Card>
      <CardContent>
        <form action={end} className="space-y-3">
          <input type="hidden" name="agreementId" value={agreement.id} />
          <Field label="Último día del acuerdo" required hint="Tiene que ser el final de una cuota: 7, 14, 21 o fin de mes.">
            {(props) => (
              <div className="space-y-1">
                <Input {...props} name="endsOn" type="date" value={endsOn} onChange={(event) => setEndsOn(event.target.value)} required />
                <DateInWords value={endsOn} />
              </div>
            )}
          </Field>
          <ChipRow wrap aria-label="Atajos">
            <Chip selected={endsOn === thisInstallment} onClick={() => setEndsOn(thisInstallment)}>Al acabar esta cuota</Chip>
            <Chip selected={endsOn === thisMonth} onClick={() => setEndsOn(thisMonth)}>A fin de mes</Chip>
          </ChipRow>

          {error ? <p role="alert" className="rounded-sm bg-warning-soft px-3 py-2 text-sm text-warning">{error}</p> : null}

          {settlement ? (
            <div className="space-y-2 rounded-sm border border-border p-3 text-sm" data-testid="settlement">
              <p className="font-semibold">Liquidación a {formatFullDate(settlement.ends_on)}</p>
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
                <dt className="text-muted">Queda por cobrar hasta ese día</dt>
                <dd className="text-right font-medium"><Money value={settlement.owed_minor} /></dd>
                <dt className="text-muted">Crédito sin asignar (a devolver)</dt>
                <dd className="text-right font-medium"><Money value={settlement.credit_minor} /></dd>
                <dt className="text-muted">Cuotas posteriores que se anulan</dt>
                <dd className="text-right font-medium">{settlement.to_void.length}</dd>
                {settlement.withdraw && settlement.withdraw.length > 0 ? (
                  <>
                    <dt className="text-muted">Días cancelados sin firmar que se retiran</dt>
                    <dd className="text-right font-medium">{settlement.withdraw.length}</dd>
                  </>
                ) : null}
              </dl>
              {settlement.blocked.length > 0 ? (
                <p className="text-warning">
                  Hay dinero en {settlement.blocked.map((row) => formatWeekRange(row)).join(', ')}. Cambia el reparto de esos pagos
                  antes de finalizar.
                </p>
              ) : null}
              {settlement.credit_minor > 0 ? (
                <p className="text-xs text-muted">El crédito se devuelve con un reembolso desde el pago correspondiente.</p>
              ) : null}
            </div>
          ) : null}

          <Field label="Motivo" hint={`Lo verá ${agreement.client_name ?? 'el cliente'} en el aviso.`}>
            {(props) => <Textarea {...props} name="reason" rows={2} maxLength={500} />}
          </Field>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="danger" size="sm" disabled={!settlement?.can_end}>
              <Pending idle="Finalizar el acuerdo" busy="Finalizando…" />
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
