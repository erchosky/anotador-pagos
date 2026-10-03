'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Scale } from 'lucide-react';
import { toast } from 'sonner';
import { formatMoney } from '@/shared/money';
import { Button, Card, CardContent, Field, Input, MoneyInput, Textarea, useActionOutcome } from '@/shared/ui';
import { reconcileAccountAction } from '../actions';

function SubmitButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="secondary" disabled={pending || disabled}>
      <Scale aria-hidden />
      {pending ? 'Conciliando…' : 'Conciliar'}
    </Button>
  );
}

/** Never edits history: the difference becomes an audited adjustment (BR-69). */
export function ReconcileForm({
  accountId,
  accountName,
  currentBalanceMinor,
  today,
  idempotencyKey,
}: {
  accountId: string;
  accountName: string;
  currentBalanceMinor: number;
  today: string;
  idempotencyKey: string;
}) {
  const [open, setOpen] = useState(false);
  const [real, setReal] = useState<number | null>(currentBalanceMinor);
  const [state, action] = useActionState(reconcileAccountAction, { status: 'idle' as const });

  useActionOutcome(state, (result) => {
    if (result.status === 'success') setOpen(false);
  });

  useEffect(() => {
    if (state.status === 'success') toast.success('Cuenta conciliada');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  if (!open) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <Scale aria-hidden />
        Conciliar
      </Button>
    );
  }

  const difference = (real ?? 0) - currentBalanceMinor;

  return (
    <Card>
      <CardContent>
        <form action={action} className="space-y-3">
          <input type="hidden" name="accountId" value={accountId} />
          <input type="hidden" name="realBalanceMinor" value={real ?? ''} />
          <input type="hidden" name="idempotencyKey" value={idempotencyKey} />

          <p className="text-sm text-muted">
            La app dice que en {accountName} hay {formatMoney(currentBalanceMinor)}. Si el saldo real es otro, se
            creará un ajuste con la diferencia.
          </p>

          <Field label="Saldo real" required>
            {(props) => <MoneyInput {...props} value={real} onValueChange={setReal} />}
          </Field>

          <Field label="Fecha" required>
            {(props) => <Input {...props} name="occurredOn" type="date" defaultValue={today} required />}
          </Field>

          <Field label="Motivo">{(props) => <Textarea {...props} name="reason" rows={2} maxLength={500} />}</Field>

          {difference !== 0 ? (
            <p className="text-sm">
              Ajuste: <span className="font-semibold tabular">{formatMoney(difference, { signDisplay: 'always' })}</span>
            </p>
          ) : (
            <p className="text-sm text-muted">No hay diferencia que ajustar.</p>
          )}

          <div className="flex gap-2">
            <SubmitButton disabled={real === null || difference === 0} />
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
