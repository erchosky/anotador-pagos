import type { Metadata } from 'next';
import { Suspense } from 'react';
import { requireClientPage } from '@/shared/auth';
import { PageContainer, PageHeader, SkeletonList } from '@/shared/ui';
import { listNotifications } from '@/modules/notifications/queries';
import { NotificationList } from '@/modules/notifications/components/notification-list';

export const metadata: Metadata = { title: 'Avisos' };
export const dynamic = 'force-dynamic';

async function Content() {
  const session = await requireClientPage();
  const notifications = await listNotifications(session);

  return <NotificationList notifications={notifications} returnPath="/cliente/avisos" role="CLIENT" />;
}

export default function ClientNotificationsPage() {
  return (
    <PageContainer>
      <PageHeader title="Avisos" description="Lo que ha pasado en el acuerdo." />
      <Suspense fallback={<SkeletonList rows={4} />}>
        <Content />
      </Suspense>
    </PageContainer>
  );
}
