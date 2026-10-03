import type { Metadata } from 'next';
import { orNotFound } from '@/shared/errors/page';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { Button, Card, CardContent, PageContainer, Section } from '@/shared/ui';
import { getClientWeek } from '@/modules/client/queries';
import { ClientWeekView } from '@/modules/client/components/client-week';
import { PreviewBanner } from '@/modules/client/components/preview-banner';
import { resolveAttachmentUrls } from '@/modules/attachments/queries';
import { listComments, listReactions } from '@/modules/comments/queries';

export const metadata: Metadata = { title: 'Ver como cliente' };
export const dynamic = 'force-dynamic';

export default async function ClientPreviewWeekPage({ params }: { params: Promise<{ periodId: string }> }) {
  const session = await requireOwnerPage();
  const { periodId } = await params;
  const week = await orNotFound(getClientWeek(session, periodId));

  const attachmentUrls = await resolveAttachmentUrls(session, week.blocks);
  const comments = await listComments(session, week.version_id!);
  const reactions = await listReactions(session, week.version_id!);

  return (
    <PageContainer>
      <PreviewBanner />

      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/vista-cliente">
            <ArrowLeft aria-hidden />
            Vista de cliente
          </Link>
        </Button>
      </div>

      <ClientWeekView week={week} attachmentUrls={attachmentUrls} timezone={session.timezone}>
        <Section title="Comentarios">
          <Card>
            <CardContent className="space-y-2">
              <p className="text-sm text-muted">
                {comments.length === 0
                  ? 'Tu cliente todavía no ha comentado nada aquí.'
                  : `${comments.length} ${comments.length === 1 ? 'comentario' : 'comentarios'} y ${reactions.length} ${
                      reactions.length === 1 ? 'reacción' : 'reacciones'
                    }.`}
              </p>
              <p className="text-xs text-faint">
                En la vista previa no se puede escribir. Para responder, abre la cuota desde Cuotas.
              </p>
            </CardContent>
          </Card>
        </Section>
      </ClientWeekView>
    </PageContainer>
  );
}
