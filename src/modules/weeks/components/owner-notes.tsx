'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Lock } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Card, CardContent, Textarea, useActionOutcome } from '@/shared/ui';
import { saveOwnerNotesAction } from '../actions';

function Submit({ dirty }: { dirty: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" variant="secondary" disabled={pending || !dirty}>
      {pending ? 'Guardando…' : 'Guardar nota'}
    </Button>
  );
}

/**
 * A note on the week for the OWNER's eyes only (§14.6). It lives in
 * `weekly_reports.owner_notes`, a table the CLIENT has no policy on, and it is
 * not part of any publication, export or projection.
 */
export function OwnerNotes({ reportId, periodId, initial }: { reportId: string; periodId: string; initial: string }) {
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [state, action] = useActionState(saveOwnerNotesAction, { status: 'idle' as const });

  useActionOutcome(state, (result) => {
    if (result.status === 'success') setSaved(value);
  });
  useEffect(() => {
    if (state.status === 'success') toast.success('Nota guardada');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  return (
    <Card className="border-dashed">
      <CardContent className="space-y-2">
        <form action={action} className="space-y-2">
          <input type="hidden" name="reportId" value={reportId} />
          <input type="hidden" name="periodId" value={periodId} />
          <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted">
            <Lock aria-hidden className="size-3.5" />
            Nota privada · solo tú la ves
          </div>
          <Textarea
            name="notes"
            rows={3}
            maxLength={4000}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="Recordatorios, contexto, lo que no va en el informe."
            aria-label="Nota privada de la cuota"
          />
          <div className="flex justify-end">
            <Submit dirty={value !== saved} />
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
