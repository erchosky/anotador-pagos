import { formatDateTime, formatWeekRange } from '@/shared/dates';
import { Badge, Card, CardContent, Metric, ProgressBar, Section, StatusBadge } from '@/shared/ui';
import { BlockRenderer } from '@/modules/weeks/components/block-renderer';
import type { ResolvedAsset } from '@/modules/attachments/queries';
import type { ReportBlock } from '@/modules/weeks/types';
import type { ClientWeek } from '../queries';

/** The published week as the CLIENT reads it; shared with the OWNER preview. */
export function ClientWeekView({
  week,
  attachmentUrls,
  timezone,
  confirmed = false,
  children,
}: {
  week: ClientWeek & { blocks: ReportBlock[] };
  attachmentUrls: Record<string, ResolvedAsset>;
  timezone: string;
  /** The money for this week has been acknowledged (§35). */
  confirmed?: boolean;
  /** Comments and reactions, omitted in the read-only preview. */
  children?: React.ReactNode;
}) {
  return (
    <>
      <header className="flex items-start justify-between gap-3 pb-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">{formatWeekRange(week)}</h1>
          {week.published_at ? (
            <p className="text-sm text-muted">Publicado el {formatDateTime(week.published_at, timezone)}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <StatusBadge status={week.status} />
          {confirmed ? <Badge tone="positive">Pago confirmado</Badge> : null}
        </div>
      </header>

      <Card>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <Metric label="Importe" value={week.amount_due_minor} />
            <Metric label="Pagado" value={week.paid_minor} tone="positive" />
            <Metric
              label="Pendiente"
              value={week.outstanding_minor}
              tone={week.outstanding_minor > 0 ? 'warning' : 'muted'}
            />
          </div>
          <ProgressBar value={week.paid_minor} total={week.amount_due_minor} />
        </CardContent>
      </Card>

      <Section title="Trabajo realizado">
        <Card>
          <CardContent className="space-y-4">
            {week.title ? <h2 className="text-lg font-semibold tracking-tight">{week.title}</h2> : null}
            {week.blocks.length === 0 ? (
              <p className="text-sm text-muted">Esta cuota se publicó sin contenido.</p>
            ) : (
              <BlockRenderer blocks={week.blocks} attachmentUrls={attachmentUrls} />
            )}
          </CardContent>
        </Card>
      </Section>

      {children}
    </>
  );
}
