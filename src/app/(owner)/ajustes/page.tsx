import type { Metadata } from 'next';
import { Activity, ChevronRight, Eye, Handshake, HeartPulse, ShieldCheck, Tags, Trash2, Users } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { List, PageContainer, PageHeader, Row, Section, ThemeToggle } from '@/shared/ui';
import { SignOutButton } from '@/modules/auth/components/sign-out-button';
import { PushToggle } from '@/modules/push/components/push-toggle';
import { pushPublicKey } from '@/modules/push/actions';

export const metadata: Metadata = { title: 'Ajustes' };
export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const session = await requireOwnerPage();
  const pushKey = await pushPublicKey();

  return (
    <PageContainer width="wide">
      <PageHeader title="Ajustes" description={session.displayName} />

      <Section title="El acuerdo">
        <List>
          <Row
            href="/ajustes/acuerdo"
            leading={<Handshake aria-hidden />}
            title="Acuerdo"
            subtitle="Tarifa, fechas y pausas"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
          <Row
            href="/ajustes/personas"
            leading={<Users aria-hidden />}
            title="Personas"
            subtitle="Quién tiene acceso"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
          <Row
            href="/vista-cliente"
            leading={<Eye aria-hidden />}
            title="Ver como cliente"
            subtitle="Exactamente lo que ve tu cliente"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
        </List>
      </Section>

      <Section title="Avanzado">
        <List>
          <Row
            href="/ajustes/categorias"
            leading={<Tags aria-hidden />}
            title="Categorías de gasto"
            subtitle="Cómo clasificas lo que gastas"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
          <Row
            href="/actividad"
            leading={<Activity aria-hidden />}
            title="Actividad"
            subtitle="Registro de todo lo que ha pasado"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
          <Row
            href="/ajustes/seguridad"
            leading={<ShieldCheck aria-hidden />}
            title="Seguridad"
            subtitle="Tu nombre y tu contraseña"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
          <Row
            href="/ajustes/archivos"
            leading={<Trash2 aria-hidden />}
            title="Papelera"
            subtitle="Archivos borrados que aún se pueden recuperar"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
          <Row
            href="/salud"
            leading={<HeartPulse aria-hidden />}
            title="Salud"
            subtitle="Base de datos, copias, archivos y trabajos"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
        </List>
      </Section>

      {pushKey ? (
        <Section title="Avisos">
          <List>
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div>
                <p className="text-sm font-medium">Avisos en este dispositivo</p>
                <p className="text-xs text-muted">
                  Un aviso breve cuando haya algo nuevo. Nunca incluye importes: los detalles están dentro de la aplicación.
                </p>
              </div>
              <PushToggle publicKey={pushKey} />
            </div>
          </List>
        </Section>
      ) : null}

      <Section title="Apariencia">
        <List>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm font-medium">Tema</span>
            <ThemeToggle />
          </div>
        </List>
      </Section>

      <Section title="Sesión">
        <List>
          <div className="flex items-center justify-between px-4 py-3">
            <div>
              <p className="text-sm font-medium">Cerrar sesión</p>
              <p className="text-xs text-muted">Tendrás que volver a entrar con tu contraseña.</p>
            </div>
            <SignOutButton />
          </div>
        </List>
      </Section>

      <p className="pt-6 text-center text-xs text-faint">Zona horaria del espacio: {session.timezone}</p>
    </PageContainer>
  );
}
