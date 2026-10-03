import type { Metadata } from 'next';
import { Suspense } from 'react';
import { query, requireClientPage } from '@/shared/auth';
import { formatLongDate } from '@/shared/dates';
import { PageContainer, SkeletonList } from '@/shared/ui';
import { getClientDashboard } from '@/modules/client/queries';
import { listDayCancellations } from '@/modules/day-cancellations/queries';
import { ClientDashboardView } from '@/modules/client/components/client-dashboard';

export const metadata: Metadata = { title: 'Inicio' };
export const dynamic = 'force-dynamic';

async function Content() {
  const session = await requireClientPage();
  const [data, cancellations, agreement] = await Promise.all([
    getClientDashboard(session),
    listDayCancellations(session),
    query(session, (db) =>
      db.one<{ ends_on: string | null }>(
        'select ends_on::text as ends_on from public.client_agreements where workspace_id = $1 order by starts_on desc limit 1',
        [session.workspaceId],
      ),
    ),
  ]);

  return (
    <>
      {agreement?.ends_on ? (
        <p className="mb-4 rounded-sm bg-surface-muted px-3 py-2 text-sm" data-testid="agreement-ended">
          El acuerdo terminó el {formatLongDate(agreement.ends_on)}. Si queda algo por pagar, lo ves aquí abajo.
        </p>
      ) : null}
    <ClientDashboardView
      data={data}
      displayName={session.displayName}
      timezone={session.timezone}
      weekBasePath="/cliente/semanas"
      pendingDayCancellations={cancellations.filter((ticket) => ticket.status === 'PENDING')}
    />
    </>
  );
}

export default function ClientHomePage() {
  return (
    <PageContainer width="wide">
      <Suspense fallback={<SkeletonList rows={4} />}>
        <Content />
      </Suspense>
    </PageContainer>
  );
}
