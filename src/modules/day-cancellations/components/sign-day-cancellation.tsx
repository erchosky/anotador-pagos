'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Check, PenTool } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Card, CardContent, Checkbox, StickyActionBar, cn } from '@/shared/ui';
import { SignaturePad } from '@/modules/confirmations/components/signature-pad';
import { confirmDayCancellationAction } from '../actions';

function Submit({ ready }: { ready: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" block disabled={pending || !ready} data-testid="day-cancellation-sign">
      <Check aria-hidden />
      {pending ? 'Firmando…' : 'Firmar'}
    </Button>
  );
}

/**
 * The CLIENT signs the ticket: tick the statement, draw the signature,
 * submit. The same gesture as confirming a payment, and like it, the
 * statement is exactly what the database froze when the ticket was written.
 */
export function SignDayCancellation({ id, statement }: { id: string; statement: string }) {
  const [state, action] = useActionState(confirmDayCancellationAction, { status: 'idle' as const });
  const [signature, setSignature] = useState<Blob | null>(null);
  const [accepted, setAccepted] = useState(false);
  const ready = signature !== null && accepted;

  useEffect(() => {
    if (state.status === 'success') toast.success('Firmado');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  if (state.status === 'success') return null;

  return (
    <form
      action={(formData) => {
        if (signature) formData.set('signature', new File([signature], 'firma.png', { type: 'image/png' }));
        action(formData);
      }}
      className="space-y-4 pb-action-bar desk:pb-0"
    >
      <input type="hidden" name="id" value={id} />

      <Card>
        <CardContent className="space-y-3">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <PenTool aria-hidden className="size-4 text-muted" />
            Tu firma
          </p>

          <SignaturePad onChange={setSignature} />

          <label
            className={cn(
              'flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors',
              accepted ? 'border-accent bg-accent-soft/30' : 'border-border hover:bg-surface-muted',
            )}
          >
            <Checkbox
              name="accepted"
              checked={accepted}
              onChange={(event) => setAccepted(event.target.checked)}
              className="mt-0.5"
              required
            />
            <span className="text-sm leading-relaxed" data-testid="day-cancellation-statement">
              {statement}
            </span>
          </label>
        </CardContent>
      </Card>

      {state.status === 'error' ? (
        <p role="alert" className="rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger">
          {state.message}
        </p>
      ) : null}

      <StickyActionBar>
        <Submit ready={ready} />
        {!ready ? (
          <p className="pt-2 text-center text-xs text-muted">
            {signature === null ? 'Firma para poder confirmar.' : 'Marca la casilla para poder confirmar.'}
          </p>
        ) : null}
      </StickyActionBar>
    </form>
  );
}
