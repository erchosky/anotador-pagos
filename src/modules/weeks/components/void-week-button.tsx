'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Ban } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Card, CardContent, Field, Textarea, useActionOutcome } from '@/shared/ui';
import { voidWeekAction } from '../actions';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

/**
 * Voids an installment that should never have been billed.
 *
 * Only offered while nothing is allocated to it — the database refuses
 * otherwise, and offering a button that always fails is worse than not
 * offering one. The installment is not deleted: it stays, marked VOID,
 * because the agreement's history has to keep saying that it happened, and
 * it is never generated again (0059). Days not charged for a reason are a
 * different thing: `/dias-cancelados`.
 */
export function VoidWeekButton({ periodId, allocatedMinor }: { periodId: string; allocatedMinor: number }) {
  const [confirming, setConfirming] = useState(false);
  const [state, voidWeek] = useActionState(voidWeekAction, { status: 'idle' as const });

  // Closing the form is a state adjustment; the toast is the effect.
  useActionOutcome(state, (result) => {
    if (result.status === 'success') setConfirming(false);
  });

  useEffect(() => {
    if (state.status === 'success') toast.success('Cuota anulada');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  if (allocatedMinor !== 0) return null;

  if (!confirming) {
    return (
      <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
        <Ban aria-hidden />
        Anular cuota
      </Button>
    );
  }

  return (
    <Card>
      <CardContent>
        <form action={voidWeek} className="space-y-3">
          <input type="hidden" name="periodId" value={periodId} />

          <p className="text-sm text-muted">
            Anular es para una cuota que no debería existir: deja de contar como deuda, desaparece para tu cliente
            y no se vuelve a generar. Es definitivo; el registro se conserva marcado como anulada, con el motivo.
          </p>
          <p className="text-sm text-muted">
            Si lo que quieres es no cobrar unos días (enfermedad, un viaje…), usa «Cancelar días»: queda
            registrado con el motivo y lo firma tu cliente.
          </p>

          <Field label="Motivo">
            {(props) => <Textarea {...props} name="reason" rows={2} maxLength={500} />}
          </Field>

          <div className="flex gap-2">
            <Button type="submit" variant="danger" size="sm">
              <Pending idle="Sí, anular la cuota" busy="Anulando…" />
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
