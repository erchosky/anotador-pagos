import Link from 'next/link';
import { Wrench } from 'lucide-react';
import type { OperationalMode } from '@/shared/auth/types';

/**
 * Shown to everyone while the installation is not in NORMAL mode (0048). The
 * OWNER gets the way back; the CLIENT gets the plain fact that nothing they
 * do right now will be saved.
 */
export function ModeBanner({ mode, role }: { mode: OperationalMode; role: 'OWNER' | 'CLIENT' }) {
  if (mode === 'NORMAL') return null;
  const text =
    mode === 'MAINTENANCE'
      ? 'En mantenimiento: se puede consultar todo, pero no se guarda nada por ahora.'
      : 'Modo de solo lectura: se puede consultar todo, pero no se guarda nada por ahora.';
  return (
    <div role="status" className="flex items-center gap-2 border-b border-warning/40 bg-warning-soft px-4 py-2 text-sm text-warning">
      <Wrench aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{text}</span>
      {role === 'OWNER' ? (
        <Link href="/salud" className="shrink-0 font-medium underline-offset-2 hover:underline">
          Salud
        </Link>
      ) : null}
    </div>
  );
}
