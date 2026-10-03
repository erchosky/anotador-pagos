'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Check, Copy, Undo2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Card, CardContent, Field, Textarea, useActionOutcome } from '@/shared/ui';
import { annulDayCancellationAction, withdrawDayCancellationAction } from '../actions';
import type { DayCancellationStatus } from '../status';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

/**
 * What the OWNER can do with a ticket: send the link while it waits for a
 * signature, withdraw it before it is signed, annul it after. Nothing here
 * edits a ticket; each is a new fact on top of it.
 */
export function OwnerTicketActions({
  id,
  status,
  clientName,
}: {
  id: string;
  status: DayCancellationStatus;
  clientName: string | null;
}) {
  const [withdrawState, withdraw] = useActionState(withdrawDayCancellationAction, { status: 'idle' as const });
  const [annulState, annul] = useActionState(annulDayCancellationAction, { status: 'idle' as const });
  const [open, setOpen] = useState<'withdraw' | 'annul' | null>(null);
  const [copied, setCopied] = useState(false);
  const who = clientName ?? 'el cliente';

  useActionOutcome(withdrawState, (result) => {
    if (result.status === 'success') setOpen(null);
  });
  useActionOutcome(annulState, (result) => {
    if (result.status === 'success') setOpen(null);
  });
  useEffect(() => {
    if (withdrawState.status === 'success') toast.success('Ticket retirado');
    if (withdrawState.status === 'error') toast.error(withdrawState.message);
  }, [withdrawState]);
  useEffect(() => {
    if (annulState.status === 'success') toast.success('Días cancelados anulados');
    if (annulState.status === 'error') toast.error(annulState.message);
  }, [annulState]);

  // No secret in it: the page asks for the CLIENT's session, and the
  // database lets only the person named sign.
  const link = `${globalThis.location?.origin ?? ''}/cliente/dias-cancelados/${id}`;

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success('Enlace copiado');
    } catch {
      toast.error('No hemos podido copiar. Selecciona el texto y cópialo a mano.');
    }
  }

  if (status === 'PENDING') {
    return (
      <Card>
        <CardContent className="space-y-3">
          <div>
            <p className="text-sm font-medium">Esperando la firma de {who}</p>
            <p className="text-xs text-muted">
              Le ha llegado un aviso en la app. Si quieres, mándale también el enlace por donde habléis.
            </p>
          </div>
          <div className="flex gap-2">
            <input
              readOnly
              value={link}
              onFocus={(event) => event.target.select()}
              aria-label="Enlace para firmar"
              className="h-11 w-full rounded-sm border border-border bg-surface px-3 text-xs text-text"
            />
            <Button type="button" variant="secondary" size="icon" aria-label="Copiar enlace" onClick={copy}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            </Button>
          </div>

          {open === 'withdraw' ? (
            <form action={withdraw} className="space-y-2 border-t border-border pt-3">
              <input type="hidden" name="id" value={id} />
              <p className="text-sm text-muted">El enlace dejará de servir y las cuotas se quedan como estaban.</p>
              <Textarea name="reason" rows={2} maxLength={500} placeholder="Motivo (opcional)" aria-label="Motivo" />
              <div className="flex gap-2">
                <Button type="submit" variant="danger" size="sm">
                  <Pending idle="Retirar" busy="Retirando…" />
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(null)}>
                  Cancelar
                </Button>
              </div>
            </form>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setOpen('withdraw')}>
              <X aria-hidden />
              Retirar sin firmar
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  if (status === 'CONFIRMED') {
    return open === 'annul' ? (
      <Card>
        <CardContent>
          <form action={annul} className="space-y-3">
            <input type="hidden" name="id" value={id} />
            <p className="text-sm text-muted">
              Las cuotas volverán a deber lo que este ticket descontó, y {who} recibirá un aviso con el motivo. El
              ticket firmado se conserva, marcado como anulado. El dinero que se movió a otras cuotas al firmar se
              queda donde está.
            </p>
            <Field label="Motivo" required>
              {(props) => <Textarea {...props} name="reason" rows={2} maxLength={500} placeholder="Al final sí se trabajó…" required />}
            </Field>
            <div className="flex gap-2">
              <Button type="submit" variant="danger" size="sm">
                <Pending idle="Anular y volver a cobrar" busy="Anulando…" />
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(null)}>
                Cancelar
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    ) : (
      <Button variant="ghost" size="sm" onClick={() => setOpen('annul')}>
        <Undo2 aria-hidden />
        Anular estos días cancelados
      </Button>
    );
  }

  return null;
}
