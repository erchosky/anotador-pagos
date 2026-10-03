import type { Metadata } from 'next';
import { orNotFound } from '@/shared/errors/page';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatDateTime, formatWeekRange } from '@/shared/dates';
import { Badge, Button, Card, CardContent, PageContainer, PageHeader, cn } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import { getWeekDetail, getVersionBlocks } from '@/modules/weeks/queries';
import { blockText, diffBlocks, summarizeDiff } from '@/modules/weeks/diff';
import { BLOCK_LABELS as LABELS } from '@/modules/weeks/types';

export const metadata: Metadata = { title: 'Versiones' };
export const dynamic = 'force-dynamic';

/**
 * What changed between two publications of a week (§14.5): the immutable
 * versions in `weekly_report_versions`, compared block by block. Not a text
 * diff engine — a list of what was added, removed and modified.
 */
export default async function WeekVersionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ periodId: string }>;
  searchParams: Promise<{ de?: string; a?: string }>;
}) {
  const session = await requireOwnerPage();
  const { periodId } = await params;
  const { de, a } = await searchParams;
  const week = await orNotFound(getWeekDetail(session, periodId));
  const versions = [...week.publicationHistory].sort((x, y) => x.version_number - y.version_number);

  const to = versions.find((v) => String(v.version_number) === a) ?? versions[versions.length - 1] ?? null;
  const from = versions.find((v) => String(v.version_number) === de) ?? versions[Math.max(versions.indexOf(to!) - 1, 0)] ?? null;

  const [beforeBlocks, afterBlocks] = await Promise.all([
    from ? getVersionBlocks(session, from.version_id) : Promise.resolve([]),
    to ? getVersionBlocks(session, to.version_id) : Promise.resolve([]),
  ]);
  const entries = from && to && from.version_id !== to.version_id ? diffBlocks(beforeBlocks, afterBlocks) : [];
  const summary = summarizeDiff(entries);

  const href = (patch: { de?: number; a?: number }) =>
    `/semanas/${periodId}/versiones?de=${patch.de ?? from?.version_number ?? ''}&a=${patch.a ?? to?.version_number ?? ''}` as AppRoute;

  return (
    <PageContainer width="wide">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={`/semanas/${periodId}`}>
            <ArrowLeft aria-hidden />
            Cuota {formatWeekRange(week)}
          </Link>
        </Button>
      </div>
      <PageHeader title="Versiones publicadas" description="Qué cambió de una publicación a la siguiente." />

      {versions.length < 2 ? (
        <Card>
          <CardContent>
            <p className="text-sm text-muted">Hace falta haber publicado al menos dos veces para comparar.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
          <Card>
            <CardContent className="space-y-2">
              <p className="text-xs uppercase tracking-wide text-muted">Publicaciones</p>
              <ol className="space-y-1">
                {versions.map((version) => (
                  <li key={version.version_id} className="flex items-center justify-between gap-2 text-sm">
                    <div>
                      <p className="font-medium">
                        v{version.version_number}{' '}
                        {version.status === 'PUBLISHED' ? <Badge tone="positive">actual</Badge> : version.status === 'WITHDRAWN' ? <Badge>retirada</Badge> : null}
                      </p>
                      <p className="text-xs text-faint">{formatDateTime(version.published_at, session.timezone)}</p>
                    </div>
                    <div className="flex gap-1">
                      <Link href={href({ de: version.version_number })} className={cn('rounded-xs px-1.5 py-0.5 text-xs', from?.version_id === version.version_id ? 'bg-accent text-accent-contrast' : 'text-accent hover:underline')}>
                        de
                      </Link>
                      <Link href={href({ a: version.version_number })} className={cn('rounded-xs px-1.5 py-0.5 text-xs', to?.version_id === version.version_id ? 'bg-accent text-accent-contrast' : 'text-accent hover:underline')}>
                        a
                      </Link>
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">
                  v{from?.version_number} → v{to?.version_number}
                </span>
                <Badge tone="positive">{summary.added} añadidos</Badge>
                <Badge tone="danger">{summary.removed} eliminados</Badge>
                <Badge tone="warning">{summary.modified} modificados</Badge>
              </div>
              {entries.length === 0 ? (
                <p className="text-sm text-muted">Elige dos versiones distintas.</p>
              ) : (
                <ol className="divide-y divide-border" data-testid="version-diff">
                  {entries.map((entry, index) => (
                    <li key={index} className="py-2 text-sm">
                      {entry.kind === 'same' ? (
                        <div className="text-muted">
                          <span className="text-2xs uppercase tracking-wide">{LABELS[entry.block.type]}</span>
                          <p className="whitespace-pre-wrap">{blockText(entry.block)}</p>
                        </div>
                      ) : entry.kind === 'added' ? (
                        <div className="rounded-sm bg-positive-soft px-2 py-1">
                          <span className="text-2xs uppercase tracking-wide text-positive">Añadido · {LABELS[entry.block.type]}</span>
                          <p className="whitespace-pre-wrap">{blockText(entry.block)}</p>
                        </div>
                      ) : entry.kind === 'removed' ? (
                        <div className="rounded-sm bg-danger-soft px-2 py-1">
                          <span className="text-2xs uppercase tracking-wide text-danger">Eliminado · {LABELS[entry.block.type]}</span>
                          <p className="whitespace-pre-wrap line-through opacity-70">{blockText(entry.block)}</p>
                        </div>
                      ) : (
                        <div className="rounded-sm bg-warning-soft px-2 py-1">
                          <span className="text-2xs uppercase tracking-wide text-warning">Modificado · {LABELS[entry.after.type]}</span>
                          <p className="whitespace-pre-wrap line-through opacity-60">{blockText(entry.before)}</p>
                          <p className="whitespace-pre-wrap">{blockText(entry.after)}</p>
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </PageContainer>
  );
}
