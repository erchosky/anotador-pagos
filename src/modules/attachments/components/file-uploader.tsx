'use client';

import { useActionState, useEffect, useRef, useState, useTransition } from 'react';
import { FileUp, ImagePlus, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button, cn, useActionOutcome } from '@/shared/ui';
import { uploadAttachmentAction, type UploadedAttachment } from '../actions';
import { ACCEPTED_INPUT, MAX_UPLOAD_BYTES, MAX_UPLOAD_MEGABYTES, processImage } from '../image-processing';

interface FileUploaderProps {
  label?: string;
  accept?: 'image' | 'any';
  onUploaded: (attachment: UploadedAttachment, previewUrl: string) => void;
}

export function FileUploader({ label = 'Subir archivo', accept = 'any', onUploaded }: FileUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [state, upload, uploading] = useActionState(uploadAttachmentAction, { status: 'idle' as const });
  const [transitioning, startTransition] = useTransition();
  const pending = uploading || transitioning;
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
  const pendingPreview = useRef<string | null>(null);

  // Clearing the preview is a state adjustment, so it happens during render;
  // the toast and the callback are effects on the outside world.
  useActionOutcome(state, (result) => {
    if (result.status !== 'idle') setPreview(null);
  });

  useEffect(() => {
    if (state.status === 'success') {
      onUploaded(state.data, pendingPreview.current ?? '');
      if (inputRef.current) inputRef.current.value = '';
    }
    if (state.status === 'error') toast.error(state.message);
    // The callback identity is not part of the result we are reacting to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  // Release the object URL when this uploader goes away.
  useEffect(() => {
    return () => {
      if (pendingPreview.current) URL.revokeObjectURL(pendingPreview.current);
    };
  }, []);

  async function handleFile(file: File): Promise<void> {
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error(`El archivo supera el máximo de ${MAX_UPLOAD_MEGABYTES} MB.`);
      return;
    }

    const formData = new FormData();
    // Downscaling renames the file, so the name the person chose travels apart.
    formData.set('originalName', file.name);

    if (file.type.startsWith('image/')) {
      const processed = await processImage(file);
      pendingPreview.current = processed.previewUrl;
      setPreview({ url: processed.previewUrl, name: file.name });

      formData.set('file', processed.file);
      if (processed.thumbnail) formData.set('thumbnail', processed.thumbnail);
      formData.set('width', String(processed.width));
      formData.set('height', String(processed.height));
    } else {
      pendingPreview.current = null;
      setPreview({ url: '', name: file.name });
      formData.set('file', file);
    }

    // useActionState's dispatch must run inside a transition, otherwise its
    // pending flag never flips and the progress indicator lies.
    startTransition(() => {
      upload(formData);
    });
  }

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept={accept === 'image' ? 'image/png,image/jpeg,image/webp' : ACCEPTED_INPUT}
        className="sr-only"
        aria-label={label}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void handleFile(file);
        }}
      />

      {preview ? (
        <div className="flex items-center gap-3 rounded-md border border-border p-2">
          {preview.url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview.url} alt="" className="size-14 rounded-sm object-cover" />
          ) : (
            <div className="flex size-14 items-center justify-center rounded-sm bg-surface-muted">
              <FileUp aria-hidden className="size-5 text-muted" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{preview.name}</p>
            <p className="flex items-center gap-1.5 text-xs text-muted">
              {pending ? (
                <>
                  <Loader2 aria-hidden className="size-3 animate-spin" />
                  Subiendo…
                </>
              ) : (
                'Listo'
              )}
            </p>
            {pending ? (
              <div
                role="progressbar"
                aria-label="Subiendo archivo"
                className="mt-1 h-1 w-full overflow-hidden rounded-full bg-surface-muted"
              >
                <div className="h-full w-1/3 animate-[pulse_1.2s_ease-in-out_infinite] rounded-full bg-accent" />
              </div>
            ) : null}
          </div>
          {!pending ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Quitar"
              onClick={() => {
                setPreview(null);
                if (inputRef.current) inputRef.current.value = '';
              }}
            >
              <X aria-hidden />
            </Button>
          ) : null}
        </div>
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={pending}
          onClick={() => inputRef.current?.click()}
          className={cn(pending && 'opacity-60')}
        >
          {accept === 'image' ? <ImagePlus aria-hidden /> : <FileUp aria-hidden />}
          {label}
        </Button>
      )}

      <p className="text-xs text-muted">
        {accept === 'image' ? 'PNG, JPEG o WEBP' : 'PNG, JPEG, WEBP o PDF'} · máximo {MAX_UPLOAD_MEGABYTES} MB
      </p>
    </div>
  );
}
