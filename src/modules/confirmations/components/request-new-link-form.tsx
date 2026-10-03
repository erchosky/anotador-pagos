'use client';

import { useActionState, useEffect } from 'react';
import { Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/shared/ui';
import { requestNewLinkAction } from '../actions';

/**
 * The safe thing to offer on an expired link (Phase 26): tell the OWNER, who
 * decides whether to issue another. Nothing financial is regenerated here.
 */
export function RequestNewLinkForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(requestNewLinkAction, { status: 'idle' as const });

  useEffect(() => {
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  if (state.status === 'success') {
    return (
      <p className="text-center text-sm text-muted" role="status">
        Hecho. Se ha avisado para que te envíen un enlace nuevo.
      </p>
    );
  }

  return (
    <form action={action} className="text-center">
      <input type="hidden" name="token" value={token} />
      <Button type="submit" variant="secondary" disabled={pending}>
        <Send aria-hidden />
        {pending ? 'Avisando…' : 'Pedir un enlace nuevo'}
      </Button>
    </form>
  );
}
