'use client';

import { useActionState, useEffect, useState } from 'react';
import Link from 'next/link';
import { useFormStatus } from 'react-dom';
import { Check, Copy, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { formatDateTime, formatShortDate, dateOnlyOf } from '@/shared/dates';
import { Badge, Button, Card, CardContent, Textarea, useActionOutcome } from '@/shared/ui';
import { requestConfirmationAction, revokeConfirmationAction } from '../actions';
import type { PaymentConfirmationState } from '../queries';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

/**
 * The confirmation block on a payment (§33).
 *
 * The link is shown once, right after it is created, because only its hash is
 * stored. Losing it means revoking and asking again — which is the same thing
 * that keeps a stale snapshot from circulating.
 */
export function ConfirmationBlock({
  paymentId,
  state,
  timezone,
  canRequest,
}: {
  paymentId: string;
  state: PaymentConfirmationState;
  timezone: string;
  canRequest: boolean;
}) {
  const [requestState, request] = useActionState(requestConfirmationAction, { status: 'idle' as const });
  const [revokeState, revoke] = useActionState(revokeConfirmationAction, { status: 'idle' as const });
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);

  const link =
    requestState.status === 'success'
      ? `${globalThis.location?.origin ?? ''}/cliente/confirmar/${requestState.data.token}`
      : null;

  useActionOutcome(revokeState, (result) => {
    if (result.status === 'success') setConfirming(false);
  });

  useEffect(() => {
    if (requestState.status === 'error') toast.error(requestState.message);
  }, [requestState]);

  useEffect(() => {
    if (revokeState.status === 'success') toast.success('Solicitud revocada');
    if (revokeState.status === 'error') toast.error(revokeState.message);
  }, [revokeState]);

  async function copy(): Promise<void> {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success('Enlace copiado');
    } catch {
      toast.error('No hemos podido copiar. Selecciona el texto y cópialo a mano.');
    }
  }

  if (link) {
    return (
      <Card className="border-accent/40">
        <CardContent className="space-y-2">
          <p className="text-sm font-medium">Enlace de confirmación</p>
          <p className="text-xs text-muted">
            Cópialo y envíaselo a tu cliente por donde habléis. No volverás a verlo: si lo pierdes, revoca la
            solicitud y crea otra.
          </p>
          <div className="flex gap-2">
            <input
              readOnly
              value={link}
              onFocus={(event) => event.target.select()}
              aria-label="Enlace de confirmación"
              className="h-11 w-full rounded-sm border border-border bg-surface px-3 text-xs text-text"
            />
            <Button type="button" variant="secondary" size="icon" aria-label="Copiar enlace" onClick={copy}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (state.exists && state.status === 'CONFIRMED' && state.confirmed_at) {
    const superseded = state.matches_allocations === false;
    return (
      <Card className={superseded ? 'border-warning/40' : undefined}>
        <CardContent className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm font-medium text-positive">
                <Check aria-hidden className="size-4" />
                Confirmado por {state.client_name ?? 'el cliente'}
              </p>
              <p className="text-xs text-muted">{formatDateTime(state.confirmed_at, timezone)}</p>
            </div>
            {state.confirmation_id ? (
              <Button asChild variant="secondary" size="sm">
                <Link href={`/pagos/${paymentId}/confirmacion/${state.confirmation_id}`}>Ver</Link>
              </Button>
            ) : null}
          </div>

          {superseded ? (
            <div className="space-y-2 rounded-sm bg-warning-soft px-3 py-2 text-sm text-warning" data-testid="confirmation-superseded">
              <p>
                Esta firma corresponde a un reparto anterior: las cuotas que cubre el pago han cambiado después.
                La firma se conserva tal cual; si quieres una confirmación del reparto actual, retírala y pide otra.
              </p>
              {state.request_id ? (
                confirming ? (
                  <form action={revoke} className="space-y-2">
                    <input type="hidden" name="requestId" value={state.request_id} />
                    <input type="hidden" name="paymentId" value={paymentId} />
                    <Textarea name="reason" rows={2} maxLength={500} placeholder="Motivo (opcional)" aria-label="Motivo" />
                    <div className="flex gap-2">
                      <Button type="submit" variant="secondary" size="sm">
                        <Pending idle="Retirar y poder pedir otra" busy="Retirando…" />
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                        Cancelar
                      </Button>
                    </div>
                  </form>
                ) : (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setConfirming(true)}>
                    Retirar esta confirmación
                  </Button>
                )
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  if (state.exists && state.status === 'PENDING' && state.request_id) {
    return (
      <Card>
        <CardContent className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Pendiente de confirmar</p>
              <p className="text-xs text-muted">
                {state.expires_at
                  ? `Caduca el ${formatShortDate(dateOnlyOf(state.expires_at, timezone))}`
                  : 'Enviada'}
                {state.client_viewed_at ? ` · visto ${formatDateTime(state.client_viewed_at, timezone)}` : ' · sin abrir'}
              </p>
            </div>
            <Badge tone="warning">Pendiente</Badge>
          </div>

          {confirming ? (
            <form action={revoke} className="space-y-2 border-t border-border pt-3">
              <input type="hidden" name="requestId" value={state.request_id} />
              <input type="hidden" name="paymentId" value={paymentId} />
              <p className="text-sm text-muted">
                Revocar deja el enlace inservible. Podrás crear otro con los datos actuales.
              </p>
              <Textarea name="reason" rows={2} maxLength={500} placeholder="Motivo (opcional)" aria-label="Motivo" />
              <div className="flex gap-2">
                <Button type="submit" variant="danger" size="sm">
                  <Pending idle="Revocar" busy="Revocando…" />
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                  Cancelar
                </Button>
              </div>
            </form>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
              <X aria-hidden />
              Revocar solicitud
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  const wasRevokedOrExpired = state.exists && (state.status === 'REVOKED' || state.status === 'EXPIRED');

  return (
    <Card>
      <CardContent className="space-y-3">
        <div>
          <p className="text-sm font-medium">Sin confirmar</p>
          <p className="text-xs text-muted">
            {wasRevokedOrExpired
              ? state.status === 'EXPIRED'
                ? 'La solicitud anterior caducó. Puedes crear otra.'
                : `${state.revoke_reason ? `La solicitud anterior se retiró (${state.revoke_reason}).` : 'Revocaste la solicitud anterior.'} Puedes crear otra con el reparto actual.`
              : 'Pide a tu cliente que confirme que este pago corresponde a estas cuotas.'}
          </p>
        </div>

        {canRequest ? (
          <form action={request}>
            <input type="hidden" name="paymentId" value={paymentId} />
            <Button type="submit" size="sm">
              <Send aria-hidden />
              <Pending idle="Solicitar confirmación" busy="Creando enlace…" />
            </Button>
          </form>
        ) : (
          <p className="text-xs text-muted">
            Aplica el pago a alguna cuota para poder pedir la confirmación.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
