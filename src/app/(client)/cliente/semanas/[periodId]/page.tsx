import type { Metadata } from 'next';
import { orNotFound } from '@/shared/errors/page';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { query, requireClientPage } from '@/shared/auth';
import { Button, PageContainer, Section } from '@/shared/ui';
import { getClientWeek } from '@/modules/client/queries';
import { ClientWeekView } from '@/modules/client/components/client-week';
import { CommentThread } from '@/modules/comments/components/comment-thread';
import { listComments, listReactions } from '@/modules/comments/queries';
import { resolveAttachmentUrls } from '@/modules/attachments/queries';
import { listConfirmedPeriodIds } from '@/modules/confirmations/queries';
import { listDayCancellations } from '@/modules/day-cancellations/queries';
import { DayCancellationList } from '@/modules/day-cancellations/components/day-cancellation-list';

export const metadata: Metadata = { title: 'Cuota' };
export const dynamic = 'force-dynamic';

export default async function ClientWeekPage({ params }: { params: Promise<{ periodId: string }> }) {
  const session = await requireClientPage();
  const { periodId } = await params;
  const week = await orNotFound(getClientWeek(session, periodId));

  // Everything below depends on the week and on nothing else; each call is
  // its own transaction, so they run side by side instead of one after another
  // (six round trips became two: the week, then the rest at once).
  const [confirmedPeriods, attachmentUrls, comments, reactions, cancellations] = await Promise.all([
    listConfirmedPeriodIds(session),
    resolveAttachmentUrls(session, week.blocks),
    listComments(session, week.version_id!),
    listReactions(session, week.version_id!),
    listDayCancellations(session, { periodId: week.id }),
    // «Visto» for the OWNER, recorded once per publication (0048); never blocks the page.
    week.version_id
      ? query(session, (db) => db.query('select public.mark_viewed($1, $2)', ['publication', week.version_id])).catch(() => undefined)
      : Promise.resolve(),
  ]);

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/cliente/semanas">
            <ArrowLeft aria-hidden />
            Cuotas
          </Link>
        </Button>
      </div>

      <ClientWeekView
        week={week}
        attachmentUrls={attachmentUrls}
        timezone={session.timezone}
        confirmed={confirmedPeriods.has(week.id)}
      >
        {cancellations.length > 0 ? (
          <Section title="Días cancelados">
            <DayCancellationList tickets={cancellations} basePath="/cliente/dias-cancelados" />
          </Section>
        ) : null}

        <Section title="Comentarios">
          <CommentThread
            versionId={week.version_id!}
            periodId={week.id}
            comments={comments}
            reactions={reactions}
            currentUserId={session.userId}
            returnPath={`/cliente/semanas/${week.id}`}
          />
        </Section>
      </ClientWeekView>
    </PageContainer>
  );
}
