'use client';

import { useActionState, useEffect, useState } from 'react';
import { Download, Eye, EyeOff, FileText, Paperclip, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge, Button, Checkbox, ConfirmDialog, cn, useActionOutcome } from '@/shared/ui';
import { linkAttachmentAction, setAttachmentSharedAction, unlinkAttachmentAction, type UploadedAttachment } from '../actions';
import { formatBytes } from '../format';
import type { EntityAttachment } from '../queries';
import { FileUploader } from './file-uploader';

/**
 * Files on a payment or a movement (§13): upload, preview, name, size, open,
 * share with the CLIENT (payments only) and remove. Every write goes through
 * its server action; the list itself is rendered from the server's answer.
 */
export function AttachmentPanel({
  entityType,
  entityId,
  attachments,
  returnPath,
  canShare,
  title = 'Archivos',
}: {
  entityType: 'PAYMENT' | 'FINANCE_TRANSACTION';
  entityId: string;
  attachments: EntityAttachment[];
  returnPath: string;
  /** Payments may share a receipt with the CLIENT; movements never. */
  canShare: boolean;
  title?: string;
}) {
  const [linkState, link] = useActionState(linkAttachmentAction, { status: 'idle' as const });
  const [shareState, setShared] = useActionState(setAttachmentSharedAction, { status: 'idle' as const });
  const [unlinkState, unlink] = useActionState(unlinkAttachmentAction, { status: 'idle' as const });
  const [removing, setRemoving] = useState<EntityAttachment | null>(null);
  const [shareNext, setShareNext] = useState(false);

  useEffect(() => {
    if (linkState.status === 'error') toast.error(linkState.message);
    if (linkState.status === 'success') toast.success('Archivo adjuntado');
  }, [linkState]);
  useEffect(() => {
    if (shareState.status === 'error') toast.error(shareState.message);
    if (shareState.status === 'success')
      toast.success(shareState.data.shared ? 'Comprobante compartido con el cliente' : 'Comprobante ahora privado');
  }, [shareState]);
  // Closing the dialog is a state adjustment; the toast is the effect.
  useActionOutcome(unlinkState, (result) => {
    if (result.status === 'success') setRemoving(null);
  });
  useEffect(() => {
    if (unlinkState.status === 'error') toast.error(unlinkState.message);
    if (unlinkState.status === 'success') toast.success('Archivo quitado');
  }, [unlinkState]);

  function handleUploaded(uploaded: UploadedAttachment) {
    const data = new FormData();
    data.set('attachmentId', uploaded.attachment_id);
    data.set('entityType', entityType);
    data.set('entityId', entityId);
    data.set('returnPath', returnPath);
    data.set('share', shareNext ? 'true' : 'false');
    link(data);
  }

  return (
    <section className="space-y-3" aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold uppercase tracking-wide text-muted">
          <Paperclip aria-hidden className="size-3.5" />
          {title}
        </h2>
        {canShare ? (
          <label className="inline-flex min-h-11 items-center gap-2 text-xs text-muted">
            <Checkbox
              checked={shareNext}
              onChange={(event) => setShareNext(event.target.checked)}
              className="size-5"
            />
            Compartir lo que suba con el cliente
          </label>
        ) : null}
      </div>

      {attachments.length > 0 ? (
        <ul className="grid gap-2 sm:grid-cols-2">
          {attachments.map((file) => {
            const isImage = file.mime_type.startsWith('image/');
            return (
              <li key={file.attachment_id} className="flex items-center gap-3 rounded-md border border-border bg-surface p-2">
                {isImage && file.url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={file.url} alt="" className="size-14 shrink-0 rounded-sm object-cover" />
                ) : (
                  <span className="flex size-14 shrink-0 items-center justify-center rounded-sm bg-surface-muted">
                    <FileText aria-hidden className="size-5 text-muted" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{file.original_filename}</p>
                  <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <span className="tabular">{formatBytes(file.size_bytes)}</span>
                    {file.uploaded_by_client ? <Badge tone="accent">Comprobante del cliente</Badge> : null}
                    {canShare ? (
                      file.visibility === 'SHARED' ? (
                        <Badge tone="positive">Visible para el cliente</Badge>
                      ) : (
                        <Badge>Privado</Badge>
                      )
                    ) : (
                      <Badge>Privado</Badge>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center">
                  {file.url ? (
                    <Button asChild variant="ghost" size="icon" aria-label={`Abrir ${file.original_filename}`}>
                      <a href={file.url} target="_blank" rel="noreferrer">
                        <Download aria-hidden />
                      </a>
                    </Button>
                  ) : null}
                  {canShare ? (
                    <form action={setShared}>
                      <input type="hidden" name="attachmentId" value={file.attachment_id} />
                      <input type="hidden" name="entityType" value={entityType} />
                      <input type="hidden" name="entityId" value={entityId} />
                      <input type="hidden" name="returnPath" value={returnPath} />
                      <input type="hidden" name="shared" value={file.visibility === 'SHARED' ? 'false' : 'true'} />
                      <Button
                        type="submit"
                        variant="ghost"
                        size="icon"
                        aria-label={
                          file.visibility === 'SHARED' ? 'Dejar de compartir con el cliente' : 'Compartir con el cliente'
                        }
                      >
                        {file.visibility === 'SHARED' ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                      </Button>
                    </form>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Quitar ${file.original_filename}`}
                    onClick={() => setRemoving(file)}
                    className={cn('text-muted hover:text-danger')}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted">Ningún archivo todavía.</p>
      )}

      <FileUploader label="Adjuntar imagen o PDF" accept="any" onUploaded={handleUploaded} />

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={removing ? `Quitar «${removing.original_filename}»` : 'Quitar archivo'}
        description="El archivo deja de estar adjunto aquí. Si nada más lo usa, se borrará pasados unos días."
        confirmLabel="Quitar"
        form="unlink-attachment-form"
      >
        <form id="unlink-attachment-form" action={unlink}>
          <input type="hidden" name="attachmentId" value={removing?.attachment_id ?? ''} />
          <input type="hidden" name="entityType" value={entityType} />
          <input type="hidden" name="entityId" value={entityId} />
          <input type="hidden" name="returnPath" value={returnPath} />
        </form>
      </ConfirmDialog>
    </section>
  );
}
