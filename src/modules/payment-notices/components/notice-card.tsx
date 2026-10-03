'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Megaphone, Paperclip, X } from 'lucide-react';
import { toast } from 'sonner';
import { formatFullDate } from '@/shared/dates';
import { Button, Card, CardContent, Money, Textarea, useActionOutcome } from '@/shared/ui';
import { dismissPaymentNoticeAction } from '../actions';
import type { PaymentNotice } from '../queries';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

/**
 * The CLIENT's «ya te he pagado», on top of the payment form it fills: what
 * they said, their screenshot, and the way to say no.
 */
export function NoticeCard({ notice, proofUrl }: { notice: PaymentNotice; proofUrl: string | null }) {
  const [state, dismiss] = useActionState(dismissPaymentNoticeAction, { status: 'idle' as const });
  const [dismissing, setDismissing] = useState(false);
  const who = notice.client_name ?? 'El cliente';
  useActionOutcome(state, (result) => {
    if (result.status === 'success') setDismissing(false);
  });
  useEffect(() => {
    // The page re-renders without this card and with the form emptied
    // (ClosedNotice says what became of it).
    if (state.status === 'success') toast.success(`Aviso descartado. ${who} verá el motivo.`);
    if (state.status === 'error') toast.error(state.message);
  }, [state, who]);

  return (
    <Card className="mb-4 border-accent/40 bg-accent-soft/30" data-testid="payment-notice">
      <CardContent className="space-y-3">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-accent">
          <Megaphone aria-hidden className="size-3.5" />
          {notice.client_name ?? 'El cliente'} dice que ha pagado
        </p>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <Money value={notice.amount_minor} className="text-2xl font-semibold tracking-tight" />
          <span className="text-sm text-muted first-letter:uppercase">
            {formatFullDate(notice.paid_on)}
            {notice.method ? ` · ${notice.method}` : ''}
          </span>
        </div>
        {notice.note ? <p className="text-sm">«{notice.note}»</p> : null}
        <div className="flex flex-wrap gap-2">
          {proofUrl ? (
            <Button asChild variant="secondary" size="sm">
              <a href={proofUrl} target="_blank" rel="noreferrer">
                <Paperclip aria-hidden />
                Ver la captura
              </a>
            </Button>
          ) : null}
          {!dismissing ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setDismissing(true)}>
              <X aria-hidden />
              No me ha llegado
            </Button>
          ) : null}
        </div>
        {dismissing ? (
          <form action={dismiss} className="space-y-2 border-t border-border pt-3">
            <input type="hidden" name="id" value={notice.id} />
            <Textarea name="reason" rows={2} maxLength={280} required aria-label="Motivo" placeholder="No me ha llegado todavía, el importe no coincide…" />
            <div className="flex gap-2">
              <Button type="submit" variant="danger" size="sm">
                <Pending idle="Descartar el aviso" busy="Descartando…" />
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setDismissing(false)}>
                Cancelar
              </Button>
            </div>
          </form>
        ) : (
          <p className="text-xs text-muted">Revisa que el dinero ha llegado y registra el pago abajo: el formulario ya viene relleno.</p>
        )}
      </CardContent>
    </Card>
  );
}

/** A notice opened from a link after it was already dismissed or recorded. */
export function ClosedNotice({ notice }: { notice: PaymentNotice }) {
  const who = notice.client_name ?? 'El cliente';
  return (
    <p className="mb-4 rounded-sm bg-surface-muted px-3 py-2 text-sm text-muted" data-testid="payment-notice-closed">
      {notice.status === 'DISMISSED' ? (
        <>
          Aviso de <Money value={notice.amount_minor} /> descartado{notice.dismiss_reason ? `: «${notice.dismiss_reason}»` : ''}. {who} ve
          el motivo.{' '}
        </>
      ) : (
        <>
          El aviso de <Money value={notice.amount_minor} /> ya está registrado.{' '}
          {notice.resolved_payment_id ? (
            <a href={`/pagos/${notice.resolved_payment_id}`} className="text-accent">
              Ver el pago
            </a>
          ) : null}{' '}
        </>
      )}
      <a href="/panel" className="text-accent">
        Volver a Inicio
      </a>
    </p>
  );
}
