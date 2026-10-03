'use client';

import { startTransition, useActionState, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button, ConfirmDialog } from '@/shared/ui';
import type { OperationalMode } from '@/shared/auth/types';
import { setOperationalModeAction } from '../actions';

const LABELS: Record<OperationalMode, string> = {
  NORMAL: 'Normal',
  READ_ONLY: 'Solo lectura',
  MAINTENANCE: 'Mantenimiento',
};

const DESCRIPTIONS: Record<OperationalMode, string> = {
  NORMAL: 'Todo funciona con normalidad.',
  READ_ONLY:
    'Se puede entrar, leer y descargar. No se registra ningún pago, reparto, reembolso, publicación, archivo ni cambio de configuración hasta volver a Normal.',
  MAINTENANCE:
    'Como Solo lectura, y además el cliente ve un aviso de mantenimiento. Úsalo mientras haces una copia o una restauración.',
};

export function ModeSwitch({ current }: { current: OperationalMode }) {
  const [state, action, pending] = useActionState(setOperationalModeAction, { status: 'idle' as const });
  const [target, setTarget] = useState<OperationalMode | null>(null);

  useEffect(() => {
    if (state.status === 'error') toast.error(state.message);
    if (state.status === 'success') toast.success(`Modo: ${LABELS[state.data.mode]}`);
  }, [state]);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">{DESCRIPTIONS[current]}</p>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(LABELS) as OperationalMode[]).map((mode) => (
          <Button
            key={mode}
            type="button"
            size="sm"
            variant={mode === current ? 'primary' : 'secondary'}
            disabled={pending || mode === current}
            onClick={() => setTarget(mode)}
          >
            {LABELS[mode]}
          </Button>
        ))}
      </div>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        title={target ? `Pasar a ${LABELS[target]}` : ''}
        confirmLabel="Cambiar"
        confirmVariant={target === 'NORMAL' ? 'primary' : 'danger'}
        onConfirm={() => {
          if (!target) return;
          const data = new FormData();
          data.set('mode', target);
          setTarget(null);
          startTransition(() => action(data));
        }}
      >
        <p className="text-sm text-muted">{target ? DESCRIPTIONS[target] : null}</p>
      </ConfirmDialog>
    </div>
  );
}
