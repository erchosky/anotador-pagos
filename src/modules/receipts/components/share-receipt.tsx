'use client';

import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Check, Copy, Link2, Share2, X } from 'lucide-react';
import { toast } from 'sonner';
import { formatShortDate, dateOnlyOf } from '@/shared/dates';
import { Badge, Button, Card, CardContent } from '@/shared/ui';
import { createReceiptLinkAction, revokeReceiptLinkAction } from '../actions';
import type { ReceiptLinkState } from '../queries';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

/**
 * Sharing a receipt (Feature A).
 *
 * The link is shown once, right after it is created, because only its sha256
 * is stored — the same rule the confirmation link follows, and the reason a
 * lost link is regenerated rather than looked up. Regenerating revokes the
 * previous one in the same act, so what was already sent stops opening.
 */
export function ShareReceipt({ paymentId, link }: { paymentId: string; link: ReceiptLinkState }) {
  const [createState, create] = useActionState(createReceiptLinkAction, { status: 'idle' as const });
  const [, revoke] = useActionState(revokeReceiptLinkAction, { status: 'idle' as const });
  const [copied, setCopied] = useState(false);

  // The token we just minted, but only while the server still says there is a
  // live link: retiring one must take its URL off the screen too, or the page
  // goes on offering something that no longer opens.
  const url =
    createState.status === 'success' && link.expiresAt
      ? `${globalThis.location?.origin ?? ''}/recibo/${createState.data.token}`
      : null;

  const live = link.expiresAt !== null;

  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('No hemos podido copiarlo. Selecciónalo a mano.');
    }
  }

  async function share() {
    if (!url) return;
    // Web Share where the device has it — a phone shares to WhatsApp in one
    // tap — and the clipboard everywhere else.
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try {
        await navigator.share({ title: 'Recibo', text: 'Aquí tienes el recibo de tu pago.', url });
        return;
      } catch {
        // Cancelling the sheet is not an error; fall through to copying.
      }
    }
    await copy();
  }

  return (
    <Card>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Recibo para el cliente</h2>
          {link.expiresAt ? (
            <Badge tone="positive">Enlace activo</Badge>
          ) : (
            <Badge tone="neutral">Sin compartir</Badge>
          )}
        </div>

        {url ? (
          <div className="space-y-2">
            <p className="break-all rounded-md bg-surface-muted px-3 py-2 font-mono text-xs" data-testid="receipt-url">
              {url}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={share}>
                <Share2 aria-hidden />
                Compartir
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={copy}>
                {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                {copied ? 'Copiado' : 'Copiar enlace'}
              </Button>
            </div>
            <p className="text-xs text-faint">
              Guárdalo ahora: por seguridad no se vuelve a mostrar. Si lo pierdes, genera otro y este dejará de abrir.
            </p>
          </div>
        ) : link.expiresAt ? (
          <p className="text-sm text-muted">
            Hay un enlace compartido, válido hasta el {formatShortDate(dateOnlyOf(link.expiresAt, 'UTC'))}.
            {link.viewCount > 0
              ? ` Se ha abierto ${link.viewCount === 1 ? 'una vez' : `${link.viewCount} veces`}.`
              : ' Todavía no se ha abierto.'}{' '}
            El enlace sólo se muestra al crearlo; si lo has perdido, genera uno nuevo.
          </p>
        ) : (
          <p className="text-sm text-muted">
            Un enlace de sólo lectura con el importe, el método, la fecha y las cuotas que cubre. No enseña la firma
            ni ningún comprobante, ni ningún otro pago. Caduca a los 30 días y puedes retirarlo cuando quieras.
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <form action={create}>
            <input type="hidden" name="paymentId" value={paymentId} />
            <Button type="submit" variant={live ? 'secondary' : 'primary'} size="sm">
              <Link2 aria-hidden />
              <Pending idle={live ? 'Generar uno nuevo' : 'Crear enlace'} busy="Generando…" />
            </Button>
          </form>
          {link.expiresAt ? (
            <form action={revoke}>
              <input type="hidden" name="paymentId" value={paymentId} />
              <Button type="submit" variant="ghost" size="sm">
                <X aria-hidden />
                <Pending idle="Retirar" busy="Retirando…" />
              </Button>
            </form>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
