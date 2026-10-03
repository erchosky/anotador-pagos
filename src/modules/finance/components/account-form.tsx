'use client';

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useFormStatus } from 'react-dom';
import { Landmark } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Card, CardContent, Field, Input, MoneyInput, Select, Textarea } from '@/shared/ui';
import { createAccountAction } from '../actions';
import { ACCOUNT_TYPE_LABELS, type AccountType } from '../labels';

const TYPES = (Object.keys(ACCOUNT_TYPE_LABELS) as AccountType[]).map((value) => ({ value, label: ACCOUNT_TYPE_LABELS[value] }));

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" block disabled={pending}>
      <Landmark aria-hidden />
      {pending ? 'Creando…' : 'Crear cuenta'}
    </Button>
  );
}

export function AccountForm({ today }: { today: string }) {
  const router = useRouter();
  const [state, action] = useActionState(createAccountAction, { status: 'idle' as const });
  const [opening, setOpening] = useState<number | null>(null);

  useEffect(() => {
    if (state.status === 'success') {
      toast.success('Cuenta creada');
      router.push('/finanzas/cuentas');
    }
    if (state.status === 'error') toast.error(state.message);
  }, [state, router]);

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="openingBalanceMinor" value={opening ?? 0} />

      <Card>
        <CardContent className="space-y-4">
          <Field label="Nombre" required error={state.status === 'error' ? state.fieldErrors?.name : undefined}>
            {(props) => <Input {...props} name="name" maxLength={60} required autoFocus placeholder="PayPal" />}
          </Field>

          <Field label="Tipo" required>
            {(props) => (
              <Select {...props} name="type" required defaultValue="PAYPAL">
                {TYPES.map((type) => (
                  <option key={type.value} value={type.value}>
                    {type.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          <Field
            label="Saldo inicial"
            hint="Lo que ya tienes en esta cuenta. Se registra como un movimiento de origen desconocido."
          >
            {(props) => <MoneyInput {...props} value={opening} onValueChange={setOpening} placeholder="0,00" />}
          </Field>

          <Field label="Fecha del saldo inicial">
            {(props) => <Input {...props} name="openingDate" type="date" defaultValue={today} />}
          </Field>

          <Field label="Notas">{(props) => <Textarea {...props} name="notes" rows={2} maxLength={500} />}</Field>
        </CardContent>
      </Card>

      {state.status === 'error' ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {state.message}
        </p>
      ) : null}

      <SubmitButton />
    </form>
  );
}
