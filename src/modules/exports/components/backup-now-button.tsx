'use client';

import { useActionState, useEffect } from 'react';
import { useFormStatus } from 'react-dom';
import { DatabaseBackup } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/shared/ui';
import { backupNowAction } from '../actions';

function Label() {
  const { pending } = useFormStatus();
  return <>{pending ? 'Guardando copia…' : 'Hacer una copia ahora'}</>;
}

export function BackupNowButton() {
  const [state, run] = useActionState(backupNowAction, { status: 'idle' as const });
  useEffect(() => {
    if (state.status === 'success') toast.success('Copia guardada fuera de Supabase');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);
  return (
    <form action={run}>
      <Button type="submit" variant="secondary" size="sm">
        <DatabaseBackup aria-hidden />
        <Label />
      </Button>
    </form>
  );
}
