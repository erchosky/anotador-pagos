'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Ban } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Card, CardContent, Field, Textarea, useActionOutcome } from '@/shared/ui';
import { voidTransactionAction } from '../actions';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

/**
 * Undoes a movement that was recorded by mistake.
 *
 * The database walks the whole chain back — the entries, the funding lots the
 * money created and the consumptions that spent it — or refuses, if the money
 * has since been spent and the lots cannot be released. Movements that belong
 * to a payment are not offered here: those are voided as payments.
 */
export function VoidTransactionButton({
  transactionId,
  description,
}: {
  transactionId: string;
  description: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [state, voidTransaction] = useActionState(voidTransactionAction, { status: 'idle' as const });

  // Closing the form is a state adjustment; the toast is the effect.
  useActionOutcome(state, (result) => {
    if (result.status === 'success') setConfirming(false);
  });

  useEffect(() => {
    if (state.status === 'success') toast.success('Movimiento anulado');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  if (!confirming) {
    return (
      <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label={`Anular ${description}`}>
        <Ban aria-hidden />
        Anular
      </Button>
    );
  }

  return (
    <Card>
      <CardContent>
        <form action={voidTransaction} className="space-y-3">
          <input type="hidden" name="transactionId" value={transactionId} />

          <p className="text-sm text-muted">
            Se desharán los apuntes de <span className="font-medium text-text">{description}</span> y el origen de
            los fondos que generó. Si ese dinero ya se ha gastado, la operación se rechazará: recupera saldo en la
            cuenta antes de intentarlo.
          </p>

          <Field label="Motivo">
            {(props) => <Textarea {...props} name="reason" rows={2} maxLength={500} />}
          </Field>

          <div className="flex gap-2">
            <Button type="submit" variant="danger" size="sm">
              <Pending idle="Sí, anular el movimiento" busy="Anulando…" />
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
