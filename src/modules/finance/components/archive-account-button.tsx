'use client';

import { useActionState, useEffect, useState } from 'react';
import { Archive, ArchiveRestore } from 'lucide-react';
import { toast } from 'sonner';
import { Button, useActionOutcome } from '@/shared/ui';
import { archiveAccountAction, restoreAccountAction } from '../actions';

export function ArchiveAccountButton({ accountId, accountName }: { accountId: string; accountName: string }) {
  const [state, archive] = useActionState(archiveAccountAction, { status: 'idle' as const });
  const [confirming, setConfirming] = useState(false);

  useActionOutcome(state, (result) => {
    if (result.status === 'success') setConfirming(false);
  });

  useEffect(() => {
    if (state.status === 'success') toast.success('Cuenta archivada');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  if (!confirming) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
        <Archive aria-hidden />
        Archivar
      </Button>
    );
  }

  return (
    <form action={archive} className="flex items-center gap-2">
      <input type="hidden" name="accountId" value={accountId} />
      <span className="text-xs text-muted">¿Archivar {accountName}?</span>
      <Button type="submit" variant="danger" size="sm">
        Sí
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
        No
      </Button>
    </form>
  );
}

/** The way back from «Archivar»: one tap, nothing to confirm — it hides nothing. */
export function RestoreAccountButton({ accountId }: { accountId: string }) {
  const [state, restore, pending] = useActionState(restoreAccountAction, { status: 'idle' as const });

  useEffect(() => {
    if (state.status === 'success') toast.success('Cuenta recuperada');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  return (
    <form action={restore}>
      <input type="hidden" name="accountId" value={accountId} />
      <Button type="submit" variant="ghost" size="sm" disabled={pending}>
        <ArchiveRestore aria-hidden />
        Recuperar
      </Button>
    </form>
  );
}
