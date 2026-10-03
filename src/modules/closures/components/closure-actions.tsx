'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Lock, Unlock } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Card, CardContent, Field, Textarea, useActionOutcome } from '@/shared/ui';
import { closeMonthAction, reopenMonthAction } from '../actions';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

export function CloseMonthButton({
  month,
  label,
  idempotencyKey,
  hasWarnings = false,
}: {
  month: string;
  label: string;
  idempotencyKey: string;
  hasWarnings?: boolean;
}) {
  const [state, close] = useActionState(closeMonthAction, { status: 'idle' as const });
  const [confirming, setConfirming] = useState(false);

  useActionOutcome(state, (result) => {
    if (result.status === 'success') setConfirming(false);
  });

  useEffect(() => {
    if (state.status === 'success') toast.success('Mes cerrado');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  if (!confirming) {
    return (
      <Button onClick={() => setConfirming(true)}>
        <Lock aria-hidden />
        Cerrar {label}
      </Button>
    );
  }

  return (
    <Card>
      <CardContent>
        <form action={close} className="space-y-3">
          <input type="hidden" name="month" value={month} />
          <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
          <p className="text-sm text-muted">
            Se guardará una foto de {label} con las cifras de arriba{hasWarnings ? ', avisos incluidos' : ''}. Desde
            ese momento no se podrá registrar, reembolsar ni anular nada con fecha de ese mes sin reabrirlo antes;
            quedará registrado quién lo cierra y quién lo reabre.
          </p>
          <div className="flex gap-2">
            <Button type="submit">
              <Pending idle="Sí, cerrar el mes" busy="Cerrando…" />
            </Button>
            <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export function ReopenMonthButton({ month, label }: { month: string; label: string }) {
  const [state, reopen] = useActionState(reopenMonthAction, { status: 'idle' as const });
  const [confirming, setConfirming] = useState(false);

  useActionOutcome(state, (result) => {
    if (result.status === 'success') setConfirming(false);
  });

  useEffect(() => {
    if (state.status === 'success') toast.success('Mes reabierto');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  if (!confirming) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
        <Unlock aria-hidden />
        Reabrir
      </Button>
    );
  }

  return (
    <form action={reopen} className="space-y-2 rounded-md border border-border p-3">
      <input type="hidden" name="month" value={month} />
      <p className="text-sm">Reabrir {label}. El cierre anterior se conserva.</p>
      <Field label="Motivo">{(props) => <Textarea {...props} name="reason" rows={2} maxLength={500} />}</Field>
      <div className="flex gap-2">
        <Button type="submit" variant="danger" size="sm">
          <Pending idle="Reabrir" busy="Reabriendo…" />
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
