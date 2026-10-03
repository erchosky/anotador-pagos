import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { Activity } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatDateTime } from '@/shared/dates';
import { Button, Chip, ChipRow, EmptyState, List, PageContainer, PageHeader, SkeletonList } from '@/shared/ui';
import { listActivity } from '@/modules/activity/queries';
import { activityLabel } from '@/modules/activity/labels';

export const metadata: Metadata = { title: 'Actividad' };
export const dynamic = 'force-dynamic';


async function Content({ cursor, eventType }: { cursor?: string; eventType?: string }) {
  const session = await requireOwnerPage();
  const page = await listActivity(session, {
    ...(cursor ? { cursor } : {}),
    ...(eventType ? { eventType } : {}),
  });

  if (page.entries.length === 0) {
    return (
      <List>
        <EmptyState
          icon={<Activity />}
          title={eventType ? 'No hay actividad de ese tipo.' : 'Todavía no hay actividad.'}
          description="Aquí queda registrado todo lo que pasa: pagos, publicaciones y movimientos."
          {...(eventType
            ? {
                action: (
                  <Link href="/actividad" className="text-sm text-accent">
                    Ver todo
                  </Link>
                ),
              }
            : {})}
        />
      </List>
    );
  }

  return (
    <>
      <ChipRow className="mb-4">
        <Chip href="/actividad" selected={!eventType}>
          Todo
        </Chip>
        {page.eventTypes.map((type) => (
          <Chip key={type} href={`/actividad?tipo=${type}` as '/actividad'} selected={eventType === type}>
            {activityLabel(type)}
          </Chip>
        ))}
      </ChipRow>

      <List>
        {page.entries.map((entry) => (
          <div key={entry.id} className="flex items-start justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">{activityLabel(entry.event_type)}</p>
              {entry.summary ? <p className="text-xs text-muted">{entry.summary}</p> : null}
              <p className="text-xs text-faint">
                {entry.actor_type === 'SYSTEM' ? 'Automático' : (entry.actor_name ?? 'Alguien')}
              </p>
            </div>
            <time dateTime={entry.created_at} className="shrink-0 text-xs text-faint">
              {formatDateTime(entry.created_at, session.timezone)}
            </time>
          </div>
        ))}
      </List>

      {page.nextCursor ? (
        <div className="flex justify-center pt-4">
          <Button asChild variant="secondary" size="sm">
            <Link
              href={
                `/actividad?${new URLSearchParams({
                  ...(eventType ? { tipo: eventType } : {}),
                  desde: page.nextCursor,
                }).toString()}` as '/actividad'
              }
            >
              Ver más
            </Link>
          </Button>
        </div>
      ) : null}
    </>
  );
}

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ desde?: string; tipo?: string }>;
}) {
  const { desde, tipo } = await searchParams;

  return (
    <PageContainer width="wide">
      <PageHeader title="Actividad" description="Todo lo que ha pasado, en orden." />
      <Suspense fallback={<SkeletonList rows={6} />}>
        <Content {...(desde ? { cursor: desde } : {})} {...(tipo ? { eventType: tipo } : {})} />
      </Suspense>
    </PageContainer>
  );
}
