import type { Metadata } from 'next';
import { requireOwnerPage, query } from '@/shared/auth';
import { formatDateTime } from '@/shared/dates';
import { EmptyState, List, PageContainer, PageHeader, Section } from '@/shared/ui';
import { formatBytes } from '@/modules/attachments/format';
import { RestoreAttachmentButton } from '@/modules/attachments/components/restore-attachment-button';

export const metadata: Metadata = { title: 'Papelera' };
export const dynamic = 'force-dynamic';

interface ArchivedAttachment {
  attachment_id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: string;
  archived_at: string;
  pending_deletion_at: string | null;
}

/**
 * Files the OWNER deleted, while their object still exists (Feature D). The
 * backend keeps them for `attachment_deletion_grace_days`; this is the page
 * that makes that period mean something to a person: they can come back.
 */
export default async function ArchivedFilesPage() {
  const session = await requireOwnerPage();
  const files = await query(session, (db) =>
    db.query<ArchivedAttachment>('select * from public.archived_attachments($1)', [session.workspaceId]),
  );

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Papelera"
        description="Los archivos borrados se conservan un tiempo antes de eliminarse del todo. Hasta entonces puedes recuperarlos."
      />
      <Section title={`${files.length} archivo${files.length === 1 ? '' : 's'}`}>
        {files.length === 0 ? (
          <EmptyState title="La papelera está vacía" description="Nada pendiente de eliminarse." />
        ) : (
          <List>
            {files.map((file) => (
              <div key={file.attachment_id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{file.original_filename}</p>
                  <p className="text-xs text-muted">
                    {formatBytes(Number(file.size_bytes))} · borrado el {formatDateTime(file.archived_at, session.timezone)}
                    {file.pending_deletion_at
                      ? ` · se elimina el ${formatDateTime(file.pending_deletion_at, session.timezone)}`
                      : ''}
                  </p>
                </div>
                <RestoreAttachmentButton attachmentId={file.attachment_id} />
              </div>
            ))}
          </List>
        )}
      </Section>
    </PageContainer>
  );
}
