'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Card, CardContent, DayInput, Field, Input, MoneyInput, Select, StickyActionBar, Textarea } from '@/shared/ui';
import { submitPaymentNoticeAction } from '../actions';

function Submit({ ready }: { ready: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" block disabled={pending || !ready} data-testid="notice-submit">
      <Send aria-hidden />
      {pending ? 'Enviando…' : 'Avisar de que he pagado'}
    </Button>
  );
}

/**
 * «Ya te he pagado»: what the CLIENT paid, when and how, a note and, if they
 * want, the screenshot. It is a message to the OWNER, not a payment: nothing
 * is counted until the OWNER records it.
 */
export function NoticeForm({
  today,
  suggestedMinor,
  methods,
}: {
  today: string;
  suggestedMinor: number | null;
  methods: Array<{ id: string; name: string }>;
}) {
  const [state, submit] = useActionState(submitPaymentNoticeAction, { status: 'idle' as const });
  const [amount, setAmount] = useState<number | null>(suggestedMinor);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.status === 'success') {
      toast.success('Aviso enviado');
      form.current?.reset();
    }
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  return (
    <form ref={form} action={submit} className="space-y-4 pb-action-bar desk:pb-0">
      <Card>
        <CardContent className="space-y-3">
          <Field label="Importe que has pagado" required error={state.status === 'error' ? state.fieldErrors?.amount : undefined}>
            {(props) => (
              <>
                <MoneyInput {...props} value={amount} onValueChange={setAmount} />
                <input type="hidden" name="amountMinor" value={amount ?? ''} />
              </>
            )}
          </Field>
          <Field label="Día en que pagaste" required>
            {(props) => <DayInput {...props} name="paidOn" today={today} defaultValue={today} max={today} required />}
          </Field>
          <Field label="Cómo">
            {(props) => (
              <Select {...props} name="paymentMethodId" defaultValue="">
                <option value="">Sin especificar</option>
                {methods.map((method) => (
                  <option key={method.id} value={method.id}>
                    {method.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Nota" hint="Opcional. Por ejemplo, la referencia de la transferencia.">
            {(props) => <Textarea {...props} name="note" rows={2} maxLength={280} />}
          </Field>
          <Field label="Captura o justificante" hint="Opcional. Imagen o PDF.">
            {(props) => <Input {...props} name="proof" type="file" accept="image/png,image/jpeg,image/webp,application/pdf" className="h-auto py-2" />}
          </Field>
          <p className="text-xs text-muted">
            Le llega un aviso al titular; el pago cuenta cuando lo registre. Si algo no cuadra, verás aquí el motivo.
          </p>
        </CardContent>
      </Card>

      <StickyActionBar>
        <Submit ready={amount !== null && amount > 0} />
      </StickyActionBar>
    </form>
  );
}
