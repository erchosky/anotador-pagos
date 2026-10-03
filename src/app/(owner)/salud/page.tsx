import type { Metadata } from 'next';
import Link from 'next/link';
import { requireOwnerPage } from '@/shared/auth';
import { formatDateTime } from '@/shared/dates';
import { formatNumber } from '@/shared/money';
import { Badge, Card, CardContent, List, Money, PageContainer, PageHeader, Section } from '@/shared/ui';
import { healthReport, type JobSummary } from '@/modules/health/queries';
import { ModeSwitch } from '@/modules/health/components/mode-switch';
import { listScheduledBackups } from '@/modules/exports/scheduled-backup';
import { BackupNowButton } from '@/modules/exports/components/backup-now-button';

export const metadata: Metadata = { title: 'Salud' };
export const dynamic = 'force-dynamic';

type Tone = 'positive' | 'warning' | 'danger' | 'neutral';

function State({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <Badge tone={tone}>{children}</Badge>;
}

function Line({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string | null }) {
  return (
    <div className="flex items-start justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {hint ? <p className="text-xs text-muted">{hint}</p> : null}
      </div>
      <div className="shrink-0 text-right text-sm tabular">{value}</div>
    </div>
  );
}

function when(instant: string | null | undefined, timezone: string): string {
  return instant ? formatDateTime(instant, timezone) : 'nunca';
}

function jobState(job: JobSummary | null): { tone: Tone; text: string } {
  if (!job || !job.last_run_at) return { tone: 'neutral', text: 'nunca' };
  if (job.ok) return { tone: 'positive', text: 'OK' };
  return { tone: 'danger', text: 'FALLÓ' };
}

/**
 * The OWNER's operational view (AUDIT_2026-09-15.md §10). Every row is a state
 * or a count the database already knows; the storage audit is the last one the
 * nightly job wrote. No secret, no path, no stack trace.
 */
export default async function HealthPage() {
  const session = await requireOwnerPage();
  const [report, backups] = await Promise.all([healthReport(session), listScheduledBackups()]);
  const backupJob = jobState(report.jobs.backup);
  const tz = session.timezone;
  const storage = report.storage;
  const cleanup = jobState(report.jobs.storage_cleanup);
  const audit = jobState(report.jobs.storage_audit);

  return (
    <PageContainer width="wide">
      <PageHeader title="Salud" description="Estado de la base de datos, las copias, los archivos y los trabajos programados." />

      <Section title="Modo operativo">
        <Card>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-medium">Modo actual</p>
              <State tone={report.mode.mode === 'NORMAL' ? 'positive' : 'warning'}>
                {report.mode.mode === 'NORMAL' ? 'Normal' : report.mode.mode === 'READ_ONLY' ? 'Solo lectura' : 'Mantenimiento'}
              </State>
            </div>
            {report.mode.mode !== 'NORMAL' ? (
              <p className="text-xs text-muted">
                Desde {when(report.mode.changed_at, tz)}
                {report.mode.reason ? ` · ${report.mode.reason}` : ''}
              </p>
            ) : null}
            <ModeSwitch current={report.mode.mode} />
          </CardContent>
        </Card>
      </Section>

      <Section title="Infraestructura">
        <List>
          <Line
            label="Base de datos"
            value={<State tone={report.database.ok ? 'positive' : 'danger'}>{report.database.ok ? 'OK' : 'FALLO'}</State>}
            hint={report.database.latency_ms !== null ? `${report.database.latency_ms} ms` : report.database.error}
          />
          <Line
            label="Esquema"
            value={
              <State tone={report.schema.ok ? 'positive' : 'danger'}>
                {report.schema.version ?? 'desconocido'}
              </State>
            }
            hint={
              report.schema.ok
                ? `última migración: ${report.schema.latest ?? 'sin registro'}`
                : `el código espera ${report.schema.expected} (hasta ${report.schema.expected_latest}); última migración aplicada: ${report.schema.latest ?? 'sin registro'}`
            }
          />
        </List>
      </Section>

      <Section title="Copias" action={<BackupNowButton />}>
        <List>
          <Line
            label="Copia automática (cada lunes, fuera de Supabase)"
            value={<State tone={backupJob.tone}>{backupJob.text}</State>}
            hint={`último éxito: ${when(report.jobs.backup?.last_ok_at, tz)} · se guardan las ${8} últimas en Vercel Blob, con los datos, los archivos y las firmas`}
          />
          {backups.map((backup) => (
            <Line
              key={backup.pathname}
              label={formatDateTime(backup.uploadedAt, tz)}
              hint={`${formatNumber(backup.size / 1024 / 1024)} MB`}
              value={
                <a
                  className="font-medium text-accent hover:underline"
                  href={`/api/exportar/copias?archivo=${encodeURIComponent(backup.pathname)}`}
                >
                  Descargar
                </a>
              }
            />
          ))}
          <Line
            label="Última restauración de prueba"
            value={when(report.jobs.restore?.last_ok_at, tz)}
            hint="Se anota en la base de datos que recibe la restauración; en producción suele ser «nunca» y la prueba vive en CI."
          />
        </List>
      </Section>

      <Section title="Archivos">
        <List>
          <Line
            label="Limpieza de almacenamiento"
            value={<State tone={cleanup.tone}>{cleanup.text}</State>}
            hint={`última ejecución: ${when(report.jobs.storage_cleanup?.last_run_at, tz)} · último éxito: ${when(report.jobs.storage_cleanup?.last_ok_at, tz)}`}
          />
          <Line
            label="Auditoría de archivos"
            value={<State tone={audit.tone}>{audit.text}</State>}
            hint={`${when(report.jobs.storage_audit?.last_run_at, tz)} · ${storage ? `${storage.checked} rutas comprobadas` : 'sin resultado todavía'}`}
          />
          <Line
            label="Objetos huérfanos"
            value={storage ? storage.orphan_objects : '—'}
            hint="Objetos en el almacenamiento sin fila que los explique."
          />
          <Line
            label="Filas sin objeto"
            value={<State tone={!storage || storage.rows_without_object === 0 ? 'positive' : 'danger'}>{storage ? storage.rows_without_object : '—'}</State>}
            hint="Archivos registrados cuyo objeto no está donde debería."
          />
          <Line
            label="Firmas sin objeto"
            value={<State tone={!storage || storage.signatures_without_object === 0 ? 'positive' : 'danger'}>{storage ? storage.signatures_without_object : '—'}</State>}
            hint="Confirmaciones cuya firma dibujada no aparece en el almacenamiento."
          />
          <Line
            label="En la papelera"
            value={<Link href="/ajustes/archivos" className="text-accent underline-offset-2 hover:underline">{report.counts.archived_attachments}</Link>}
            hint="Archivos borrados que todavía se pueden restaurar."
          />
          <Line label="Subidas en curso" value={report.counts.open_upload_tickets} hint="Archivos subidos que ningún formulario ha enviado aún." />
        </List>
      </Section>

      <Section title="Pendiente de atención">
        <List>
          <Line label="Confirmaciones pendientes" value={report.counts.pending_confirmations} />
          <Line
            label="Dinero sin asignar"
            value={<Money value={report.counts.unallocated_minor} />}
            hint={`${report.counts.unallocated_payments} pago${report.counts.unallocated_payments === 1 ? '' : 's'} con importe libre`}
          />
        </List>
      </Section>

      <Section title="Trabajos programados">
        <List>
          {report.jobs.pg_cron.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">
              Esta base de datos no tiene pg_cron. En producción los trabajos SQL corren en Supabase; en desarrollo se ejecutan a mano.
            </p>
          ) : (
            report.jobs.pg_cron.map((job) => (
              <Line
                key={job.jobname}
                label={job.jobname}
                value={
                  <State tone={job.last_status === 'succeeded' ? 'positive' : job.last_status ? 'danger' : 'neutral'}>
                    {job.last_status ?? 'sin ejecuciones'}
                  </State>
                }
                hint={`última ejecución: ${when(job.last_run_at, tz)}`}
              />
            ))
          )}
        </List>
      </Section>
    </PageContainer>
  );
}
