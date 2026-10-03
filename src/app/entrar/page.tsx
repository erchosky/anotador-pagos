import type { Metadata } from 'next';
import Image from 'next/image';
import { redirect } from 'next/navigation';
import { getSession, homePathFor } from '@/shared/auth';
import { LoginForm } from '@/modules/auth/components/login-form';
import { publicEnv } from '@/shared/env';
import { isInternalPath } from '@/shared/validation/internal-path';

export const metadata: Metadata = { title: 'Entrar' };

/** The app is private: there is no landing page, only a way in (§188). */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const session = await getSession();
  if (session) redirect(homePathFor(session.role));

  const { next } = await searchParams;
  const safeNext = isInternalPath(next) ? next : undefined;

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-5 py-10">
      <div className="w-full max-w-[380px] space-y-8">
        <header className="space-y-3 text-center">
          {/* The logo carries the name; the heading stays for screen readers. */}
          <Image src="/icons/logo-256.png" alt="" width={128} height={128} priority className="mx-auto size-32" />
          <h1 className="sr-only">{publicEnv.NEXT_PUBLIC_APP_NAME}</h1>
          <p className="text-sm text-muted">Acceso privado</p>
        </header>

        <LoginForm {...(safeNext ? { next: safeNext } : {})} />
      </div>
    </main>
  );
}
