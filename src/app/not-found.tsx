import Link from 'next/link';
import { SearchX } from 'lucide-react';
import { getSession, homePathFor } from '@/shared/auth';
import { Button, Card, CardContent } from '@/shared/ui';

/** A page that does not exist sends the visitor to the one that does. */
export default async function NotFound() {
  const session = await getSession().catch(() => null);
  const home = session ? homePathFor(session.role) : '/entrar';

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-24 pt-10 md:px-6">
      <Card>
        <CardContent className="space-y-4 py-10 text-center">
          <SearchX aria-hidden className="mx-auto size-8 text-muted" />
          <div className="space-y-1">
            <p className="text-sm font-semibold">Esta página no existe</p>
            <p className="mx-auto max-w-[40ch] text-sm text-muted">
              Puede que el enlace esté incompleto o que lo que buscabas ya no esté aquí.
            </p>
          </div>
          <Button asChild>
            <Link href={home}>Ir al inicio</Link>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
