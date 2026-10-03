import type { Metadata } from 'next';
import { WifiOff } from 'lucide-react';

export const metadata: Metadata = { title: 'Sin conexión' };

/** Shown by the service worker when a navigation fails offline. */
export default function OfflinePage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      <WifiOff aria-hidden className="size-8 text-muted" />
      <div className="space-y-1.5">
        <h1 className="text-xl font-semibold tracking-tight">Sin conexión</h1>
        <p className="mx-auto max-w-[34ch] text-sm text-muted">
          Necesitas conexión para ver tus datos. No guardamos tus cifras en el teléfono, así que en cuanto vuelvas a
          tener red todo estará al día.
        </p>
      </div>
      <p className="text-xs text-faint">Vuelve a intentarlo cuando tengas señal.</p>
    </main>
  );
}
