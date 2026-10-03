import type { Metadata } from 'next';
import { orNotFound } from '@/shared/errors/page';
import Link from 'next/link';
import { ArrowLeft, CalendarX2, GitCompareArrows, PenLine, Receipt } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { dateOnlyOf, formatCompactDate, formatDateTime, formatWeekRange } from '@/shared/dates';
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  List,
  Metric,
  Money,
  PageContainer,
  ProgressBar,
  Row,
  Section,
  StatusBadge,
} from '@/shared/ui';
import { getWeekDetail } from '@/modules/weeks/queries';
import { BlockRenderer } from '@/modules/weeks/components/block-renderer';
import { PublishControls } from '@/modules/weeks/components/publish-controls';
import { VoidWeekButton } from '@/modules/weeks/components/void-week-button';
import { OwnerNotes } from '@/modules/weeks/components/owner-notes';
import { CommentThread } from '@/modules/comments/components/comment-thread';
import { listComments, listReactions } from '@/modules/comments/queries';
import { resolveAttachmentUrls } from '@/modules/attachments/queries';
import { listConfirmedPeriodIds } from '@/modules/confirmations/queries';
import { listDayCancellations } from '@/modules/day-cancellations/queries';
import { DayCancellationList } from '@/modules/day-cancellations/components/day-cancellation-list';

export const metadata: Metadata = { title: 'Cuota' };
export const dynamic = 'force-dynamic';

export default async function WeekDetailPage({ params }: { params: Promise<{ periodId: string }> }) {
  const session = await requireOwnerPage();
  const { periodId } = await params;
  const week = await orNotFound(getWeekDetail(session, periodId));
  const [confirmedPeriods, cancellations] = await Promise.all([
    listConfirmedPeriodIds(session),
    listDayCancellations(session, { periodId: week.id }),
  ]);
  const cancelledMinor = cancellations
    .filter((ticket) => ticket.status === 'CONFIRMED')
    .flatMap((ticket) => ticket.lines)
    .filter((line) => line.billing_period_id === week.id)
    .reduce((sum, line) => sum + line.amount_minor, 0);
  const isConfirmed = confirmedPeriods.has(week.id);

  const showingPublished = week.publication !== null;
  const blocks = showingPublished ? week.publishedBlocks : week.blocks;
  const attachmentUrls = await resolveAttachmentUrls(session, blocks);

  const [comments, reactions] = week.publication
    ? await Promise.all([
        listComments(session, week.publication.version_id),
        listReactions(session, week.publication.version_id),
      ])
    : [[], []];

  return (
    <PageContainer width="wide">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/semanas">
            <ArrowLeft aria-hidden />
            Cuotas
          </Link>
        </Button>
      </div>

      <header className="flex items-start justify-between gap-3 pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{formatWeekRange(week)}</h1>
          <p className="text-sm text-muted">{week.title ?? 'Sin título'}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <StatusBadge status={week.status} />
          {isConfirmed ? <Badge tone="positive">Confirmada por el cliente</Badge> : null}
        </div>
      </header>

      <Card>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <Metric label="Importe" value={week.amount_due_minor} />
            <Metric label="Pagado" value={week.allocated_minor} tone="positive" />
            <Metric label="Pendiente" value={week.outstanding_minor} tone={week.outstanding_minor > 0 ? 'warning' : 'muted'} />
          </div>
          <ProgressBar value={week.allocated_minor} total={week.amount_due_minor} />
          {cancelledMinor > 0 ? (
            <p className="flex items-center gap-1.5 text-xs text-muted">
              <CalendarX2 aria-hidden className="size-3.5" />
              Era de <Money value={week.amount_due_minor + cancelledMinor} />: <Money value={cancelledMinor} /> de días cancelados.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button asChild size="sm" variant="secondary">
              <Link href={`/semanas/${week.id}/editar`}>
                <PenLine aria-hidden />
                {week.report_id ? 'Editar informe' : 'Escribir informe'}
              </Link>
            </Button>
            {week.outstanding_minor > 0 ? (
              <Button asChild size="sm" variant="ghost">
                <Link href={`/pagos/nuevo?semana=${week.id}`}>
                  <Receipt aria-hidden />
                  Registrar pago
                </Link>
              </Button>
            ) : null}
            {week.status !== 'VOID' && week.amount_due_minor > 0 ? (
              <Button asChild size="sm" variant="ghost">
                <Link href={`/dias-cancelados/nuevo?desde=${week.starts_on}&hasta=${week.ends_on}`}>
                  <CalendarX2 aria-hidden />
                  Cancelar días
                </Link>
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Section title="Trabajo realizado">
        {blocks.length === 0 ? (
          <List>
            <EmptyState
              title="Todavía no has escrito nada para esta cuota."
              description="Cuenta lo que has hecho: el cliente lo verá cuando publiques."
              action={
                <Button asChild size="sm">
                  <Link href={`/semanas/${week.id}/editar`}>Escribir informe</Link>
                </Button>
              }
            />
          </List>
        ) : (
          <Card>
            <CardContent className="space-y-4">
              <div className="flex items-center gap-2">
                {showingPublished ? (
                  <Badge tone="positive">Publicado v{week.publication?.version_number}</Badge>
                ) : (
                  <Badge>Borrador</Badge>
                )}
                {week.has_unpublished_changes && showingPublished ? (
                  <Badge tone="warning">Cambios sin publicar</Badge>
                ) : null}
              </div>
              <BlockRenderer blocks={blocks} attachmentUrls={attachmentUrls} />
            </CardContent>
          </Card>
        )}
      </Section>

      {week.report_id ? (
        <Section title="Para ti">
          <OwnerNotes reportId={week.report_id} periodId={week.id} initial={week.owner_notes ?? ''} />
        </Section>
      ) : null}

      <Section title="Publicación">
        <Card>
          <CardContent className="space-y-3">
            <PublishControls
              reportId={week.report_id}
              periodId={week.id}
              draftVersion={week.draft_version}
              publication={week.publication}
              hasUnpublishedChanges={week.has_unpublished_changes}
              hasContent={week.blocks.length > 0}
            />

            {week.publicationHistory.length > 1 ? (
              <Button asChild variant="ghost" size="sm">
                <Link href={`/semanas/${week.id}/versiones`}>
                  <GitCompareArrows aria-hidden />
                  Comparar versiones
                </Link>
              </Button>
            ) : null}

            {week.publicationHistory.length > 0 ? (
              <ol className="space-y-1.5 border-t border-border pt-3">
                {week.publicationHistory.map((version) => (
                  <li key={version.version_id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-muted">
                      v{version.version_number} ·{' '}
                      {version.status === 'PUBLISHED'
                        ? 'publicada'
                        : version.status === 'SUPERSEDED'
                          ? 'sustituida'
                          : 'retirada'}
                      {version.withdraw_reason ? ` — ${version.withdraw_reason}` : ''}
                    </span>
                    <time dateTime={version.withdrawn_at ?? version.published_at} className="shrink-0 text-faint">
                      {formatDateTime(version.withdrawn_at ?? version.published_at, session.timezone)}
                    </time>
                  </li>
                ))}
              </ol>
            ) : null}
          </CardContent>
        </Card>
      </Section>

      {week.payments.length > 0 ? (
        <Section title="Pagos de esta cuota">
          <List>
            {week.payments.map((payment) => (
              <Row
                key={payment.id}
                href={`/pagos/${payment.id}`}
                leading={<Receipt aria-hidden />}
                title={<Money value={payment.allocated_minor} />}
                subtitle={`${payment.method ?? 'Sin método'} · ${formatCompactDate(dateOnlyOf(payment.paid_at, session.timezone))}`}
                trailing={payment.kind === 'REFUND' ? <Badge tone="danger">Reembolso</Badge> : null}
              />
            ))}
          </List>
        </Section>
      ) : null}

      {cancellations.length > 0 ? (
        <Section title="Días cancelados">
          <DayCancellationList tickets={cancellations} basePath="/dias-cancelados" />
        </Section>
      ) : null}

      {week.status !== 'VOID' && week.status !== 'CANCELLED' && week.allocated_minor === 0 ? (
        <Section title="Anular">
          <VoidWeekButton periodId={week.id} allocatedMinor={week.allocated_minor} />
        </Section>
      ) : null}

      {week.publication ? (
        <Section title="Comentarios">
          <CommentThread
            versionId={week.publication.version_id}
            periodId={week.id}
            comments={comments}
            reactions={reactions}
            currentUserId={session.userId}
            canModerate
          />
        </Section>
      ) : null}
    </PageContainer>
  );
}
