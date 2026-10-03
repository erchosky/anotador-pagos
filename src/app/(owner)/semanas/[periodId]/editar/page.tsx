import type { Metadata } from 'next';
import { orNotFound } from '@/shared/errors/page';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage, query } from '@/shared/auth';
import { formatWeekRange } from '@/shared/dates';
import { Button, Card, CardContent, PageContainer } from '@/shared/ui';
import { getWeekDetail } from '@/modules/weeks/queries';
import { resolveAttachmentUrls } from '@/modules/attachments/queries';
import { BlockEditor } from '@/modules/weeks/components/block-editor';
import { PublishControls } from '@/modules/weeks/components/publish-controls';

export const metadata: Metadata = { title: 'Editar informe' };
export const dynamic = 'force-dynamic';

export default async function EditWeekPage({ params }: { params: Promise<{ periodId: string }> }) {
  const session = await requireOwnerPage();
  const { periodId } = await params;

  // The draft is created on demand the first time the week is opened.
  await query(session, (db) => db.rpc<string>('public.ensure_weekly_report', [periodId]));
  const week = await orNotFound(getWeekDetail(session, periodId));
  const assets = await resolveAttachmentUrls(session, week.blocks);

  return (
    <PageContainer width="reading">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={`/semanas/${periodId}`}>
            <ArrowLeft aria-hidden />
            Volver a la cuota
          </Link>
        </Button>
      </div>

      <header className="pb-4">
        <h1 className="text-xl font-semibold tracking-tight">{formatWeekRange(week)}</h1>
        <p className="text-sm text-muted">Cuenta lo que has hecho en esta cuota. Se guarda solo mientras escribes.</p>
      </header>

      <BlockEditor
        reportId={week.report_id!}
        periodId={week.id}
        draftVersion={week.draft_version}
        initialTitle={week.title ?? ''}
        initialBlocks={week.blocks}
        initialAssets={assets}
      />

      <Card className="mt-6">
        <CardContent className="space-y-3">
          <p className="text-sm font-medium">Publicación</p>
          <PublishControls
            reportId={week.report_id}
            periodId={week.id}
            draftVersion={week.draft_version}
            publication={week.publication}
            hasUnpublishedChanges={week.has_unpublished_changes}
            hasContent={week.blocks.length > 0}
          />
          <p className="text-xs text-muted">
            Se publica lo último guardado. El editor guarda solo; si ves «Cambios pendientes», espera un momento o
            pulsa «Guardar ahora».
          </p>
        </CardContent>
      </Card>
    </PageContainer>
  );
}
