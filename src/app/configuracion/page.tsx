import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowRight, Check, NotebookPen, ShieldCheck, X } from 'lucide-react';
import { configurationStatus } from '@/shared/env';
import { Card, CardContent } from '@/shared/ui';

export const metadata: Metadata = { title: 'Configuración' };
export const dynamic = 'force-dynamic';

/**
 * What a machine without credentials sees.
 *
 * The alternative is an unhandled exception on every route, because nothing
 * here works without a database. This page never touches one: it reads the
 * environment, says what is missing and stops. It shows no data, real or
 * invented, and offers no way in that would pretend to work.
 */
export default function ConfigurationPage() {
  const status = configurationStatus();

  // Nothing to set up: whoever landed here wanted the application.
  if (status.configured) redirect('/entrar');

  const steps =
    status.mode === 'local'
      ? [
          {
            title: '01 · Levanta PostgreSQL',
            body: 'Una base de datos local basta. El desarrollo no necesita Docker ni credenciales en la nube (ADR-014).',
          },
          {
            title: '02 · Escribe .env.local',
            body: 'Copia .env.example y deja AUTH_PROVIDER=local y STORAGE_PROVIDER=filesystem.',
          },
          {
            title: '03 · Aplica las migraciones y crea las cuentas',
            body: 'pnpm db:bootstrap y después pnpm account:create para el propietario y el cliente.',
          },
        ]
      : [
          {
            title: '01 · Crea el proyecto de Supabase',
            // No number here: it was written as 29 and was 31 within the week,
            // which is exactly the sort of detail nobody remembers to update.
            body: 'Desactiva el registro público y aplica todas las migraciones en orden, desde 0001.',
          },
          {
            title: '02 · Escribe .env.local',
            body: 'Copia .env.example y rellena las variables de abajo. La clave privada no sale del servidor.',
          },
          {
            title: '03 · Crea las dos cuentas',
            body: 'pnpm account:create crea el propietario y el cliente desde el servidor. Reinicia al terminar.',
          },
        ];

  return (
    <main className="mx-auto min-h-dvh w-full max-w-5xl px-5 py-12">
      <div className="flex items-center gap-2.5 text-accent">
        <NotebookPen aria-hidden className="size-[22px]" />
        <span className="text-base font-semibold tracking-tight text-text">Anotador Pagos</span>
      </div>

      <p className="mt-8 text-xs font-medium tracking-[0.14em] text-muted">INSTALACIÓN PRIVADA</p>
      <h1 className="mt-2 max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">
        Un lugar para tu trabajo. Todo tu dinero, en orden.
      </h1>
      <p className="mt-4 max-w-xl text-sm text-muted">
        Esta instalación todavía no está conectada. No hay datos y ninguna operación es real hasta que termines los
        pasos de abajo.
      </p>

      <div className="mt-8 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardContent className="space-y-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold tracking-tight">Prepara tu espacio</h2>
              <span className="rounded-full bg-warning-soft px-2.5 py-1 text-xs font-medium text-warning">
                Sin conectar
              </span>
            </div>

            <ol className="space-y-4">
              {steps.map((step) => (
                <li key={step.title}>
                  <p className="text-sm font-medium">{step.title}</p>
                  <p className="mt-1 text-sm text-muted">{step.body}</p>
                </li>
              ))}
            </ol>

            <div>
              <p className="text-sm font-medium">
                Variables {status.mode === 'local' ? 'del modo local' : 'de Supabase'}
              </p>
              <ul className="mt-2 divide-y divide-border overflow-hidden rounded-md border border-border">
                {status.requirements.map((requirement) => (
                  <li key={requirement.name} className="flex items-start gap-3 bg-surface px-3 py-2.5">
                    <span
                      aria-hidden
                      className={
                        requirement.present
                          ? 'mt-0.5 rounded-full bg-positive-soft p-1 text-positive'
                          : 'mt-0.5 rounded-full bg-danger-soft p-1 text-danger'
                      }
                    >
                      {requirement.present ? <Check className="size-3" /> : <X className="size-3" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <code className="font-numeric text-xs font-medium">{requirement.name}</code>
                      <span className="block text-xs text-muted">{requirement.description}</span>
                    </span>
                    <span className="shrink-0 text-xs text-faint">
                      {requirement.present ? 'configurada' : 'falta'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <Link
              href="/entrar"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline"
            >
              Ir al acceso
              <ArrowRight aria-hidden className="size-4" />
            </Link>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardContent>
              <ShieldCheck aria-hidden className="size-6 text-accent" />
              <h2 className="mt-3 text-base font-semibold tracking-tight">Hecho para dos personas</h2>
              <p className="mt-2 text-sm text-muted">
                Un flujo sencillo, del trabajo al pago confirmado. Esta aplicación no mueve dinero.
              </p>
              <ul className="mt-4 space-y-2">
                {[
                  'Cuotas y publicaciones con historial',
                  'Efectivo, PayPal y transferencia, anotados a mano',
                  'Confirmación firmada por el cliente',
                  'Finanzas privadas del propietario',
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2 text-sm">
                    <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-positive" />
                    {item}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card>
            <CardContent>
              <p className="text-sm text-muted">
                <span className="font-medium text-text">docs/DEPLOYMENT.md</span> es el runbook completo y{' '}
                <span className="font-medium text-text">docs/SMOKE_TEST.md</span> lo que comprobar antes de usar datos
                reales. Ejecuta <span className="font-medium text-text">pnpm check:env</span> para repetir esta
                comprobación desde la terminal.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </main>
  );
}
