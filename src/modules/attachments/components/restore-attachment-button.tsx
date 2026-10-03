'use client';

import { useActionState, useEffect } from 'react';
import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/shared/ui';
import { restoreAttachmentAction } from '../actions';

export function RestoreAttachmentButton({ attachmentId }: { attachmentId: string }) {
  const [state, action, pending] = useActionState(restoreAttachmentAction, { status: 'idle' as const });

  useEffect(() => {
    if (state.status === 'error') toast.error(state.message);
    if (state.status === 'success') toast.success('Archivo restaurado');
  }, [state]);

  return (
    <form action={action}>
      <input type="hidden" name="attachmentId" value={attachmentId} />
      <Button type="submit" size="sm" variant="secondary" disabled={pending}>
        <RotateCcw aria-hidden />
        Restaurar
      </Button>
    </form>
  );
}
