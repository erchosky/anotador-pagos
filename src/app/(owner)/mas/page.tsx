import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CalendarX2, ChevronRight, FileText, Settings } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { List, PageContainer, PageHeader, Row, Section, SkeletonList } from '@/shared/ui';
import { listNotifications } from '@/modules/notifications/queries';
import { NotificationList } from '@/modules/notifications/components/notification-list';

export const metadata: Metadata = { title: 'Avisos' };
export const dynamic = 'force-dynamic';

async function Inbox() {
  const session = await requireOwnerPage();
  const notifications = await listNotifications(session);
  return <NotificationList notifications={notifications} returnPath="/mas" role="OWNER" />;
}

/** Notifications, plus the two places the phone's tab bar has no room for. */
export default function MorePage() {
  return (
    <PageContainer>
      <PageHeader title="Avisos" description="Lo que necesita tu atención." />

      <Suspense fallback={<SkeletonList rows={4} />}>
        <Inbox />
      </Suspense>

      <Section title="Ir a" className="desk:hidden">
        <List>
          <Row
            href="/dias-cancelados"
            leading={<CalendarX2 aria-hidden />}
            title="Días cancelados"
            subtitle="Días que no cobras, firmados por tu cliente"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
          <Row
            href="/informes"
            leading={<FileText aria-hidden />}
            title="Informes"
            subtitle="Cómo va el dinero"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
          <Row
            href="/ajustes"
            leading={<Settings aria-hidden />}
            title="Ajustes"
            subtitle="Acuerdo, personas y seguridad"
            trailing={<ChevronRight aria-hidden className="size-4 text-faint" />}
          />
        </List>
      </Section>
    </PageContainer>
  );
}
