import Link from 'next/link';
import { Eye } from 'lucide-react';

/** Makes it obvious the OWNER is looking through the CLIENT's eyes (§63). */
export function PreviewBanner() {
  return (
    <div className="mb-4 flex items-center gap-2.5 rounded-md bg-accent-soft px-3 py-2.5 text-sm text-accent">
      <Eye aria-hidden className="size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        Esto es exactamente lo que ve tu cliente. Es solo lectura.
      </p>
      <Link href="/panel" className="shrink-0 font-medium underline underline-offset-2">
        Salir
      </Link>
    </div>
  );
}
