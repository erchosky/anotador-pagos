'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Send, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Textarea, useActionOutcome } from '@/shared/ui';
import { publishWeekAction, withdrawPublicationAction } from '../actions';
import type { PublicationInfo } from '../types';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

export function PublishControls({
  reportId,
  periodId,
  draftVersion,
  publication,
  hasUnpublishedChanges,
  hasContent,
}: {
  reportId: string | null;
  periodId: string;
  draftVersion: number;
  publication: PublicationInfo | null;
  hasUnpublishedChanges: boolean;
  hasContent: boolean;
}) {
  const [publishState, publish] = useActionState(publishWeekAction, { status: 'idle' as const });
  const [withdrawState, withdraw] = useActionState(withdrawPublicationAction, { status: 'idle' as const });
  const [confirming, setConfirming] = useState(false);
  // A stable key per draft version, so a double tap cannot publish twice (BR-49).
  const idempotencyKey = `publish-${reportId ?? 'none'}-${draftVersion}`;

  useEffect(() => {
    if (publishState.status === 'success') toast.success('Cuota publicada');
    if (publishState.status === 'error') toast.error(publishState.message);
  }, [publishState]);

  useActionOutcome(withdrawState, (result) => {
    if (result.status === 'success') setConfirming(false);
  });

  useEffect(() => {
    if (withdrawState.status === 'success') toast.success('Publicación retirada');
    if (withdrawState.status === 'error') toast.error(withdrawState.message);
  }, [withdrawState]);

  if (!reportId) return null;

  return (
    <div className="space-y-3">
      {!publication || hasUnpublishedChanges ? (
        <form action={publish}>
          <input type="hidden" name="reportId" value={reportId} />
          <input type="hidden" name="periodId" value={periodId} />
          <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
          <Button type="submit" block disabled={!hasContent}>
            <Send aria-hidden />
            <Pending
              idle={publication ? 'Publicar cambios' : 'Publicar cuota'}
              busy="Publicando…"
            />
          </Button>
          {!hasContent ? (
            <p className="pt-1.5 text-xs text-muted">Escribe algo antes de publicar.</p>
          ) : null}
        </form>
      ) : null}

      {publication ? (
        confirming ? (
          <form action={withdraw} className="space-y-2 rounded-lg border border-danger/40 bg-danger-soft/40 p-3">
            <p className="text-sm font-medium text-text">
              ¿Retirar la publicación? El cliente dejará de verla, pero el historial se conserva.
            </p>
            <input type="hidden" name="versionId" value={publication.version_id} />
            <input type="hidden" name="periodId" value={periodId} />
            <Textarea name="reason" rows={2} placeholder="Motivo (opcional)" aria-label="Motivo" />
            <div className="flex gap-2">
              <Button type="submit" variant="danger" size="sm">
                <Pending idle="Sí, retirar" busy="Retirando…" />
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                Cancelar
              </Button>
            </div>
          </form>
        ) : (
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(true)}>
            <Undo2 aria-hidden />
            Retirar publicación
          </Button>
        )
      ) : null}
    </div>
  );
}
