'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { CircleAlert, RotateCcw } from 'lucide-react';
import { Button } from './button';
import { Card, CardContent } from './card';
import { cn } from './cn';
import { Skeleton, SkeletonDashboard, SkeletonDetail, SkeletonForm, SkeletonList } from './skeleton';

/**
 * What a route shows when its server component throws.
 *
 * Next never sends the real message to the browser in production — only a
 * digest — and that is the right amount of information for the person
 * reading this: a plain sentence, a way to retry, a way home, and a short
 * reference they can quote if it keeps happening. The details are in the
 * server log under that same digest.
 */
export function RouteError({
  error,
  reset,
  home,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  home: '/panel' | '/cliente' | '/entrar';
}) {
  useEffect(() => {
    // The browser console is where a developer looks first; users never see it.
    console.error(error);
  }, [error]);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-24 pt-10 md:px-6">
      <Card>
        <CardContent className="space-y-4 py-10 text-center">
          <CircleAlert aria-hidden className="mx-auto size-8 text-danger" />
          <div className="space-y-1">
            <p className="text-sm font-semibold">Algo ha salido mal</p>
            <p className="mx-auto max-w-[40ch] text-sm text-muted">
              No hemos podido mostrar esta pantalla. Tus datos están a salvo: nada se guarda a medias.
            </p>
          </div>
          <div className="flex flex-col justify-center gap-2 sm:flex-row">
            <Button onClick={reset}>
              <RotateCcw aria-hidden />
              Reintentar
            </Button>
            <Button asChild variant="secondary">
              <Link href={home}>Ir al inicio</Link>
            </Button>
          </div>
          {error.digest ? (
            <p className="text-xs text-faint">
              Si se repite, indica esta referencia: <span className="font-mono">{error.digest}</span>
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * The skeleton a route shows while its server component loads. Four shapes,
 * not one per page: a dashboard, a list, a detail and a form (§30). A route
 * picks the shape of what it is about to render, so the page does not jump.
 */
export function RouteLoading({ variant = 'list' }: { variant?: 'dashboard' | 'list' | 'detail' | 'form' }) {
  const width = variant === 'dashboard' ? 'max-w-[1400px]' : variant === 'form' ? 'max-w-xl' : variant === 'list' ? 'max-w-5xl' : 'max-w-3xl';
  return (
    <div className={cn('mx-auto w-full space-y-4 px-4 pb-24 pt-4 md:px-6 lg:px-8', width)}>
      <div className="space-y-2 pb-2">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-64" />
      </div>
      {variant === 'dashboard' ? (
        <SkeletonDashboard />
      ) : variant === 'detail' ? (
        <SkeletonDetail />
      ) : variant === 'form' ? (
        <SkeletonForm />
      ) : (
        <SkeletonList rows={5} />
      )}
    </div>
  );
}
