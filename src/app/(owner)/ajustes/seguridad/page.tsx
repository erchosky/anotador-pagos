import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, KeyRound, ShieldCheck } from 'lucide-react';
import { requireOwnerPage, getAuthProvider } from '@/shared/auth';
import { Button, Card, CardContent, PageContainer, PageHeader, Section } from '@/shared/ui';
import { ProfileForm } from '@/modules/auth/components/profile-form';

export const metadata: Metadata = { title: 'Seguridad' };
export const dynamic = 'force-dynamic';

export default async function SecurityPage() {
  const session = await requireOwnerPage();
  const provider = await getAuthProvider();

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/ajustes">
            <ArrowLeft aria-hidden />
            Ajustes
          </Link>
        </Button>
      </div>

      <PageHeader title="Seguridad" description="Tu cuenta y tu contraseña." />

      <ProfileForm displayName={session.displayName} username={session.username} />

      <Section title="Cómo está protegida la aplicación">
        <Card>
          <CardContent className="space-y-3 text-sm text-muted">
            <p className="flex items-start gap-2">
              <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-positive" />
              <span>
                No hay registro público ni invitaciones. Solo existen dos cuentas, la tuya y la de tu cliente, y se
                administran desde el servidor.
              </span>
            </p>
            <p className="flex items-start gap-2">
              <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-positive" />
              <span>
                Tus finanzas personales no son accesibles para tu cliente en ninguna capa: la base de datos las
                bloquea, no solo la interfaz.
              </span>
            </p>
            <p className="flex items-start gap-2">
              <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-positive" />
              <span>
                Los intentos de acceso, las subidas y las exportaciones tienen límite de frecuencia, y todo
                movimiento de dinero queda registrado en Actividad.
              </span>
            </p>
          </CardContent>
        </Card>
      </Section>

      {provider.name === 'supabase' ? (
        <Section title="Verificación en dos pasos">
          <Card>
            <CardContent className="space-y-2">
              <p className="flex items-start gap-2 text-sm text-muted">
                <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>
                  Puedes añadir un segundo factor desde tu proveedor de identidad. La aplicación respeta la sesión
                  que te devuelva, así que no hace falta configurar nada aquí.
                </span>
              </p>
            </CardContent>
          </Card>
        </Section>
      ) : null}
    </PageContainer>
  );
}
