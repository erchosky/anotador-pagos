import type { Metadata } from 'next';
import { requireClientPage } from '@/shared/auth';
import { List, PageContainer, PageHeader, Section, ThemeToggle } from '@/shared/ui';
import { ProfileForm } from '@/modules/auth/components/profile-form';
import { SignOutButton } from '@/modules/auth/components/sign-out-button';
import { PushToggle } from '@/modules/push/components/push-toggle';
import { pushPublicKey } from '@/modules/push/actions';

export const metadata: Metadata = { title: 'Perfil' };
export const dynamic = 'force-dynamic';

export default async function ClientProfilePage() {
  const session = await requireClientPage();
  const pushKey = await pushPublicKey();

  return (
    <PageContainer>
      <PageHeader title="Perfil" description={session.displayName} />

      <ProfileForm displayName={session.displayName} username={session.username} />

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
    </PageContainer>
  );
}
