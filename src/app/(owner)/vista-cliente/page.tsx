import type { Metadata } from 'next';
import { Suspense } from 'react';
import { requireOwnerPage } from '@/shared/auth';
import { PageContainer, SkeletonList } from '@/shared/ui';
import { getClientDashboard } from '@/modules/client/queries';
import { ClientDashboardView } from '@/modules/client/components/client-dashboard';
import { PreviewBanner } from '@/modules/client/components/preview-banner';

export const metadata: Metadata = { title: 'Ver como cliente' };
export const dynamic = 'force-dynamic';

/**
 * "Ver como cliente" (§63).
 *
 * No session is swapped and no token is issued: the page reads the same
 * role-independent `client_*` views and renders the same components the CLIENT
 * gets. Everything that writes is left out, so the preview is read-only by
 * construction rather than by discipline.
 */
async function Content() {
  const session = await requireOwnerPage();
  const data = await getClientDashboard(session);

  return (
    <ClientDashboardView
      data={data}
      displayName={data.clientName ?? 'tu cliente'}
      timezone={session.timezone}
      weekBasePath="/vista-cliente/semanas"
      readOnly
    />
  );
}

export default function ClientPreviewPage() {
  return (
    <PageContainer width="wide">
      <PreviewBanner />
      <Suspense fallback={<SkeletonList rows={4} />}>
        <Content />
      </Suspense>
    </PageContainer>
  );
}
