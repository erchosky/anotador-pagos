'use client';

import { startTransition, useActionState, useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CloudOff,
  Copy,
  CopyPlus,
  Eye,
  FileUp,
  Heading,
  Images,
  ImagePlus,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Minus,
  MessageSquareQuote,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  StickyNote,
  Text,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatRelative, formatWeekRange } from '@/shared/dates';
import { Button, Card, CardContent, ConfirmDialog, Input, Textarea, cn, useActionOutcome } from '@/shared/ui';
import { FileUploader } from '@/modules/attachments/components/file-uploader';
import { deleteAttachmentAction, uploadAttachmentAction, type UploadedAttachment } from '@/modules/attachments/actions';
import { processImage } from '@/modules/attachments/image-processing';
import type { ResolvedAsset } from '@/modules/attachments/queries';
import { previousWeekTemplate, saveDraftAction } from '../actions';
import { BLOCK_LABELS, type BlockType, type ReportBlock } from '../types';
import { BlockRenderer } from './block-renderer';

/** Every block type the model and the renderer know, and what it is for. */
const PALETTE: Array<{ type: BlockType; hint: string; icon: typeof Text }> = [
  { type: 'PARAGRAPH', hint: 'Un párrafo', icon: Text },
  { type: 'HEADING', hint: 'Separa secciones', icon: Heading },
  { type: 'BULLET_LIST', hint: 'Puntos sueltos', icon: List },
  { type: 'NUMBERED_LIST', hint: 'Pasos en orden', icon: ListOrdered },
  { type: 'CALLOUT', hint: 'Algo a destacar', icon: StickyNote },
  { type: 'QUOTE', hint: 'Palabras de alguien', icon: MessageSquareQuote },
  { type: 'IMAGE', hint: 'Una foto con pie', icon: ImagePlus },
  { type: 'GALLERY', hint: 'Varias fotos a la vez', icon: Images },
  { type: 'ATTACHMENT', hint: 'PDF u otro documento', icon: FileUp },
  { type: 'LINK', hint: 'Una dirección web', icon: Link2 },
  { type: 'SEPARATOR', hint: 'Una línea', icon: Minus },
];

const AUTOSAVE_DELAY_MS = 2000;

function emptyBlock(type: BlockType): ReportBlock {
  const base = { id: crypto.randomUUID(), type, attachment_id: null };
  switch (type) {
    case 'BULLET_LIST':
    case 'NUMBERED_LIST':
      return { ...base, content: { items: [''] } };
    case 'CALLOUT':
      return { ...base, content: { text: '', tone: 'info' } };
    case 'LINK':
      return { ...base, content: { url: '', label: '' } };
    case 'SEPARATOR':
      return { ...base, content: {} };
    case 'IMAGE':
      return { ...base, content: { caption: '' } };
    case 'GALLERY':
      return { ...base, content: { caption: '', gallery: crypto.randomUUID() } };
    case 'ATTACHMENT':
      return { ...base, content: { label: '' } };
    default:
      return { ...base, content: { text: '' } };
  }
}

/** The editor's working set: one card per block, except galleries, which are one card per run. */
type Item = { kind: 'block'; block: ReportBlock } | { kind: 'gallery'; id: string; blocks: ReportBlock[] };

function groupItems(blocks: ReportBlock[]): Item[] {
  const items: Item[] = [];
  for (const block of blocks) {
    const last = items[items.length - 1];
    if (block.type === 'GALLERY' && last?.kind === 'gallery' && last.id === block.content?.gallery) {
      last.blocks.push(block);
    } else if (block.type === 'GALLERY') {
      items.push({ kind: 'gallery', id: block.content?.gallery ?? block.id, blocks: [block] });
    } else {
      items.push({ kind: 'block', block });
    }
  }
  return items;
}

function flatten(items: Item[]): ReportBlock[] {
  return items.flatMap((item) => (item.kind === 'block' ? [item.block] : item.blocks));
}

interface Recovery {
  version: number;
  title: string;
  blocks: ReportBlock[];
  at: string;
}

function recoveryKey(reportId: string): string {
  return `anotador:draft:${reportId}`;
}

interface BlockEditorProps {
  reportId: string;
  periodId: string;
  draftVersion: number;
  initialTitle: string;
  initialBlocks: ReportBlock[];
  /** Signed URLs for the files the draft already references. */
  initialAssets: Record<string, ResolvedAsset>;
}

/**
 * The weekly editor (§14).
 *
 * Saves itself two seconds after the last change, shows what it is doing, and
 * keeps a copy in the browser until the server has it. A version conflict is
 * never overwritten: the editor stops saving, says so, and offers to reload —
 * the local copy survives the reload as a recoverable draft.
 */
export function BlockEditor({ reportId, periodId, draftVersion, initialTitle, initialBlocks, initialAssets }: BlockEditorProps) {
  const [title, setTitle] = useState(initialTitle);
  const [items, setItems] = useState<Item[]>(() => groupItems(initialBlocks));
  const blocks = useMemo(() => flatten(items), [items]);
  const [version, setVersion] = useState(draftVersion);
  const [preview, setPreview] = useState(false);
  const [picker, setPicker] = useState(false);
  const [assets, setAssets] = useState<Record<string, ResolvedAsset>>(initialAssets);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [conflict, setConflict] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [template, setTemplate] = useState<Awaited<ReturnType<typeof previousWeekTemplate>> | null>(null);
  const [askTemplate, setAskTemplate] = useState(false);
  const [loadingTemplate, startTemplate] = useTransition();

  const [state, action, saving] = useActionState(saveDraftAction, { status: 'idle' as const });
  const [discardState, discard] = useActionState(deleteAttachmentAction, { status: 'idle' as const });
  const formRef = useRef<HTMLFormElement>(null);

  const snapshot = useMemo(() => JSON.stringify({ title, blocks }), [title, blocks]);
  const [saved, setSaved] = useState(snapshot);
  const dirty = snapshot !== saved;
  // What the in-flight save carried: typing during the save must keep the
  // editor dirty, so "saved" is the submitted snapshot, not the current one.
  const submitted = useRef(snapshot);

  // React to the save result once: adopt the new version, forget the local copy.
  useActionOutcome(state, (result) => {
    if (result.status === 'success') {
      setVersion(result.data.draft_version);
      setSaved(submitted.current);
      setLastSavedAt(new Date().toISOString());
      setConflict(false);
    }
    if (result.status === 'error' && result.code === 'VERSION_CONFLICT') setConflict(true);
  });

  useEffect(() => {
    if (state.status !== 'success') return;
    try {
      localStorage.removeItem(recoveryKey(reportId));
    } catch {
      // storage unavailable: nothing to clear
    }
  }, [state, reportId]);

  useEffect(() => {
    if (state.status === 'error' && state.code !== 'VERSION_CONFLICT') toast.error(state.message);
  }, [state]);

  useEffect(() => {
    if (discardState.status === 'error') toast.error(discardState.message);
  }, [discardState]);

  // Recovery: a copy left in this browser for this very draft version.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(recoveryKey(reportId));
      if (!raw) return;
      const stored = JSON.parse(raw) as Recovery;
      if (stored.version !== draftVersion) {
        localStorage.removeItem(recoveryKey(reportId)); // saved elsewhere since; stale
        return;
      }
      if (JSON.stringify({ title: stored.title, blocks: stored.blocks }) === JSON.stringify({ title: initialTitle, blocks: initialBlocks })) return;
      // Deferred: the offer is a reaction to storage, not to render, and an
      // effect must not set state synchronously.
      const timer = setTimeout(() => setRecovery(stored), 0);
      return () => clearTimeout(timer);
    } catch {
      // unreadable copy: ignore it
    }
    return undefined;
  }, [reportId, draftVersion, initialTitle, initialBlocks]);

  // Second barrier: the browser keeps the unsaved draft until the server has it.
  useEffect(() => {
    if (!dirty) return;
    try {
      localStorage.setItem(recoveryKey(reportId), JSON.stringify({ version, title, blocks, at: new Date().toISOString() } satisfies Recovery));
    } catch {
      // storage full or unavailable: the autosave is the first barrier anyway
    }
  }, [dirty, reportId, version, title, blocks]);

  // Autosave: a while after the last keystroke, never while a save is in flight
  // and never after a conflict, which needs a human decision first.
  useEffect(() => {
    if (!dirty || saving || conflict || preview) return;
    const timer = setTimeout(() => formRef.current?.requestSubmit(), AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [dirty, saving, conflict, preview, snapshot]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const discardAttachment = useCallback(
    (attachmentId: string | null | undefined, exceptBlockId: string) => {
      if (!attachmentId) return;
      if (blocks.some((item) => item.id !== exceptBlockId && item.attachment_id === attachmentId)) return;
      const payload = new FormData();
      payload.set('attachmentId', attachmentId);
      payload.set('periodId', periodId);
      // Outside a form, an action must run inside a transition.
      startTransition(() => discard(payload));
    },
    [blocks, periodId, discard],
  );

  const updateBlock = (id: string, patch: Partial<ReportBlock>) =>
    setItems((current) =>
      current.map((item) =>
        item.kind === 'block'
          ? item.block.id === id
            ? { kind: 'block', block: { ...item.block, ...patch } }
            : item
          : { ...item, blocks: item.blocks.map((block) => (block.id === id ? { ...block, ...patch } : block)) },
      ),
    );

  const move = (index: number, delta: number) =>
    setItems((current) => {
      const next = [...current];
      const target = index + delta;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });

  const removeItem = (item: Item) => {
    for (const block of item.kind === 'block' ? [item.block] : item.blocks) discardAttachment(block.attachment_id, block.id);
    setItems((current) => current.filter((candidate) => candidate !== item));
  };

  function applyTemplate() {
    if (!template) return;
    setItems(
      groupItems(
        template.blocks.map((block) => ({
          id: crypto.randomUUID(),
          type: block.type as BlockType,
          content: block.content as ReportBlock['content'],
          attachment_id: null,
        })),
      ),
    );
    if (!title && template.title) setTitle(template.title);
    setAskTemplate(false);
    toast.success('Plantilla aplicada. Edita lo que haga falta; se guardará solo.');
  }

  const status = conflict
    ? { icon: TriangleAlert, text: 'Sin guardar: hay un conflicto', tone: 'text-danger' }
    : saving
      ? { icon: Loader2, text: 'Guardando…', tone: 'text-muted', spin: true }
      : state.status === 'error'
        ? { icon: CloudOff, text: 'Error al guardar', tone: 'text-danger' }
        : dirty
          ? { icon: Pencil, text: 'Cambios pendientes', tone: 'text-warning' }
          : lastSavedAt
            ? { icon: Check, text: `Guardado ${formatRelative(lastSavedAt)}`, tone: 'text-positive' }
            : { icon: Check, text: 'Guardado', tone: 'text-muted' };
  const StatusIcon = status.icon;

  return (
    <form
      ref={formRef}
      action={action}
      onSubmit={() => {
        submitted.current = snapshot;
      }}
      className="space-y-4"
      data-testid="block-editor"
    >
      <input type="hidden" name="reportId" value={reportId} />
      <input type="hidden" name="periodId" value={periodId} />
      <input type="hidden" name="expectedVersion" value={version} />
      <input type="hidden" name="title" value={title} />
      <input type="hidden" name="blocks" value={JSON.stringify(blocks.map(({ id: _id, ...rest }) => rest))} />

      {conflict ? (
        <div role="alert" className="space-y-2 rounded-md border border-danger/40 bg-danger-soft px-3 py-3 text-sm text-danger">
          <p className="font-medium">El informe cambió en otra sesión.</p>
          <p>
            Para no sobrescribir nada, este editor ha dejado de guardar. Recarga para ver la versión actual; tu
            texto de aquí queda guardado en este navegador y podrás recuperarlo.
          </p>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => window.location.reload()}>
              <RefreshCw aria-hidden />
              Recargar
            </Button>
            <Button asChild size="sm" variant="ghost">
              <a href={`/semanas/${periodId}/versiones`}>Ver diferencias entre versiones</a>
            </Button>
          </div>
        </div>
      ) : null}

      {recovery ? (
        <div role="status" className="space-y-2 rounded-md border border-warning/40 bg-warning-soft px-3 py-3 text-sm text-warning">
          <p className="font-medium">Hay un borrador sin guardar de {formatRelative(recovery.at)} en este navegador.</p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setTitle(recovery.title);
                setItems(groupItems(recovery.blocks));
                setRecovery(null);
              }}
            >
              Recuperarlo
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                try {
                  localStorage.removeItem(recoveryKey(reportId));
                } catch {
                  // nothing to clear
                }
                setRecovery(null);
              }}
            >
              Descartar
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant={preview ? 'primary' : 'secondary'} size="sm" onClick={() => setPreview((value) => !value)}>
            {preview ? <Pencil aria-hidden /> : <Eye aria-hidden />}
            {preview ? 'Seguir editando' : 'Vista previa como cliente'}
          </Button>
          {!preview ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={loadingTemplate ? 'Buscando la cuota anterior' : 'Usar la cuota anterior como plantilla'}
              disabled={loadingTemplate}
              onClick={() =>
                startTemplate(async () => {
                  const result = await previousWeekTemplate(periodId);
                  if (!result.source || result.blocks.length === 0) {
                    toast.info('La cuota anterior no tiene contenido que reutilizar.');
                    return;
                  }
                  setTemplate(result);
                  setAskTemplate(true);
                })
              }
            >
              <CopyPlus aria-hidden />
              {loadingTemplate ? 'Buscando…' : 'Usar la anterior como plantilla'}
            </Button>
          ) : null}
        </div>
        <span className={cn('inline-flex items-center gap-1.5 text-xs', status.tone)} data-testid="save-status" aria-live="polite">
          <StatusIcon aria-hidden className={cn('size-3.5', 'spin' in status && status.spin && 'animate-spin')} />
          {status.text}
        </span>
      </div>

      {state.status === 'error' && state.code !== 'VERSION_CONFLICT' ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {state.message}
        </p>
      ) : null}

      {preview ? (
        <Card>
          <CardContent className="space-y-4">
            {title ? <h2 className="text-lg font-semibold tracking-tight">{title}</h2> : null}
            {blocks.length === 0 ? <p className="text-sm text-muted">Todavía no has escrito nada.</p> : <BlockRenderer blocks={blocks} attachmentUrls={assets} />}
          </CardContent>
        </Card>
      ) : (
        <>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Título de la cuota"
            aria-label="Título de la cuota"
            className="text-md font-semibold"
          />

          <ul className="space-y-2">
            {items.map((item, index) => {
              const key = item.kind === 'block' ? item.block.id : item.id;
              const label = item.kind === 'block' ? BLOCK_LABELS[item.block.type] : `Galería · ${item.blocks.length} ${item.blocks.length === 1 ? 'imagen' : 'imágenes'}`;
              return (
                <li key={key}>
                  <Card>
                    <div className="flex items-center justify-between gap-1 border-b border-border px-3 py-1.5">
                      <span className="text-xs font-medium uppercase tracking-wide text-muted">{label}</span>
                      <div className="flex items-center gap-0.5">
                        <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Subir" disabled={index === 0} onClick={() => move(index, -1)}>
                          <ArrowUp aria-hidden />
                        </Button>
                        <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Bajar" disabled={index === items.length - 1} onClick={() => move(index, 1)}>
                          <ArrowDown aria-hidden />
                        </Button>
                        {item.kind === 'block' ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8"
                            aria-label="Duplicar"
                            onClick={() =>
                              setItems((current) => [
                                ...current.slice(0, index + 1),
                                { kind: 'block', block: { ...item.block, id: crypto.randomUUID() } },
                                ...current.slice(index + 1),
                              ])
                            }
                          >
                            <Copy aria-hidden />
                          </Button>
                        ) : null}
                        <Button type="button" variant="ghost" size="icon" className="size-8 text-danger" aria-label="Eliminar" onClick={() => removeItem(item)}>
                          <Trash2 aria-hidden />
                        </Button>
                      </div>
                    </div>

                    <CardContent className="space-y-2 p-3">
                      {item.kind === 'gallery' ? (
                        <GalleryFields
                          galleryId={item.id}
                          blocks={item.blocks}
                          assets={assets}
                          onChange={(blocks) =>
                            setItems((current) => current.map((candidate) => (candidate === item ? { ...item, blocks } : candidate)))
                          }
                          onAssets={(added) => setAssets((current) => ({ ...current, ...added }))}
                          onDiscard={(block) => discardAttachment(block.attachment_id, block.id)}
                        />
                      ) : (
                        <BlockFields
                          block={item.block}
                          asset={item.block.attachment_id ? assets[item.block.attachment_id] : undefined}
                          onChange={(content) => updateBlock(item.block.id, { content })}
                          onAttach={(attachmentId, asset) => {
                            setAssets((current) => ({ ...current, [attachmentId]: asset }));
                            updateBlock(item.block.id, { attachment_id: attachmentId });
                          }}
                          onDetach={() => {
                            discardAttachment(item.block.attachment_id, item.block.id);
                            updateBlock(item.block.id, { attachment_id: null });
                          }}
                        />
                      )}
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>

          <div className="relative">
            <Button type="button" variant="secondary" block onClick={() => setPicker((value) => !value)} aria-expanded={picker}>
              <Plus aria-hidden />
              Añadir bloque
            </Button>

            {picker ? (
              <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg border border-border bg-surface p-2 sm:grid-cols-4" role="menu">
                {PALETTE.map((option) => {
                  const Icon = option.icon;
                  return (
                    <button
                      key={option.type}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const block = emptyBlock(option.type);
                        setItems((current) => [
                          ...current,
                          option.type === 'GALLERY' ? { kind: 'gallery', id: block.content.gallery!, blocks: [] } : { kind: 'block', block },
                        ]);
                        setPicker(false);
                      }}
                      className="flex flex-col items-center gap-1 rounded-sm px-2 py-3 text-xs font-medium text-muted hover:bg-surface-muted hover:text-text"
                    >
                      <Icon aria-hidden className="size-[18px]" />
                      {BLOCK_LABELS[option.type]}
                      <span className="text-2xs font-normal text-faint">{option.hint}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </>
      )}

      <div className="sticky bottom-16 z-10 flex justify-end gap-2 md:bottom-4">
        <Button type="submit" disabled={saving || !dirty || conflict} size="md">
          <Save aria-hidden />
          {saving ? 'Guardando…' : 'Guardar ahora'}
        </Button>
      </div>

      <ConfirmDialog
        open={askTemplate}
        onOpenChange={setAskTemplate}
        title="Usar la cuota anterior como plantilla"
        description={
          template?.source
            ? `Se copiará la estructura y los textos de la cuota ${formatWeekRange(template.source)} (${template.blocks.length} bloques). Las fotos y archivos no se copian. ${blocks.length > 0 ? 'Lo que hay ahora en este informe se sustituye.' : ''}`
            : undefined
        }
        confirmLabel="Aplicar plantilla"
        confirmVariant="primary"
        onConfirm={applyTemplate}
      />
    </form>
  );
}

/**
 * A gallery: several images uploaded in one go, reordered, captioned and
 * removed one by one. Each image stays its own GALLERY block so publication
 * pins each file version (BR-132).
 */
function GalleryFields({
  galleryId,
  blocks,
  assets,
  onChange,
  onAssets,
  onDiscard,
}: {
  galleryId: string;
  blocks: ReportBlock[];
  assets: Record<string, ResolvedAsset>;
  onChange: (blocks: ReportBlock[]) => void;
  onAssets: (added: Record<string, ResolvedAsset>) => void;
  onDiscard: (block: ReportBlock) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  async function handleFiles(files: FileList) {
    const list = [...files].filter((file) => file.type.startsWith('image/'));
    if (list.length === 0) return;
    setProgress({ done: 0, total: list.length });
    const added: ReportBlock[] = [];
    const newAssets: Record<string, ResolvedAsset> = {};
    for (const file of list) {
      const processed = await processImage(file);
      const data = new FormData();
      data.set('originalName', file.name);
      data.set('file', processed.file);
      if (processed.thumbnail) data.set('thumbnail', processed.thumbnail);
      data.set('width', String(processed.width));
      data.set('height', String(processed.height));
      const result = await uploadAttachmentAction({ status: 'idle' }, data);
      if (result.status === 'success') {
        const uploaded: UploadedAttachment = result.data;
        newAssets[uploaded.attachment_id] = { url: processed.previewUrl, filename: uploaded.filename, mime: uploaded.mime_type };
        added.push({ id: crypto.randomUUID(), type: 'GALLERY', content: { caption: '', gallery: galleryId }, attachment_id: uploaded.attachment_id });
      } else {
        toast.error(`${file.name}: ${result.status === 'error' ? result.message : 'no se pudo subir'}`);
      }
      setProgress((current) => (current ? { ...current, done: current.done + 1 } : current));
    }
    onAssets(newAssets);
    onChange([...blocks, ...added]);
    setProgress(null);
    if (inputRef.current) inputRef.current.value = '';
  }

  const moveImage = (index: number, delta: number) => {
    const next = [...blocks];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  };

  return (
    <div className="space-y-3">
      {blocks.length > 0 ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {blocks.map((block, index) => {
            const asset = block.attachment_id ? assets[block.attachment_id] : undefined;
            return (
              <li key={block.id} className="space-y-1 rounded-md border border-border p-1.5">
                {asset ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={asset.url} alt={block.content.caption ?? ''} className="aspect-[4/3] w-full rounded-sm object-cover" />
                ) : (
                  <div className="aspect-[4/3] w-full rounded-sm bg-surface-muted" />
                )}
                <Input
                  value={block.content.caption ?? ''}
                  onChange={(event) => onChange(blocks.map((b) => (b.id === block.id ? { ...b, content: { ...b.content, caption: event.target.value } } : b)))}
                  placeholder="Pie de foto"
                  aria-label={`Pie de foto ${index + 1}`}
                  className="h-8 text-xs"
                />
                <div className="flex items-center justify-between">
                  <div className="flex">
                    <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="Mover antes" disabled={index === 0} onClick={() => moveImage(index, -1)}>
                      <ArrowUp aria-hidden className="size-3.5" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="Mover después" disabled={index === blocks.length - 1} onClick={() => moveImage(index, 1)}>
                      <ArrowDown aria-hidden className="size-3.5" />
                    </Button>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-danger"
                    aria-label="Quitar imagen"
                    onClick={() => {
                      onDiscard(block);
                      onChange(blocks.filter((b) => b.id !== block.id));
                    }}
                  >
                    <Trash2 aria-hidden className="size-3.5" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        className="sr-only"
        aria-label="Añadir imágenes a la galería"
        onChange={(event) => {
          if (event.target.files) void handleFiles(event.target.files);
        }}
      />
      <Button type="button" variant="secondary" size="sm" disabled={progress !== null} onClick={() => inputRef.current?.click()}>
        {progress ? <Loader2 aria-hidden className="animate-spin" /> : <Images aria-hidden />}
        {progress ? `Subiendo ${progress.done + 1} de ${progress.total}…` : blocks.length === 0 ? 'Elegir imágenes' : 'Añadir más imágenes'}
      </Button>
      <p className="text-xs text-muted">Puedes seleccionar varias a la vez. Se muestran en cuadrícula y se amplían al tocarlas.</p>
    </div>
  );
}

function BlockFields({
  block,
  asset,
  onChange,
  onAttach,
  onDetach,
}: {
  block: ReportBlock;
  asset: ResolvedAsset | undefined;
  onChange: (content: ReportBlock['content']) => void;
  onAttach: (attachmentId: string, asset: ResolvedAsset) => void;
  onDetach: () => void;
}) {
  const content = block.content ?? {};

  switch (block.type) {
    case 'IMAGE':
      return (
        <div className="space-y-2">
          {block.attachment_id && asset ? (
            <div className="space-y-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={asset.url} alt={content.caption ?? ''} className="max-h-64 w-full rounded-sm object-cover" />
              <Button type="button" variant="ghost" size="sm" onClick={onDetach}>
                <Trash2 aria-hidden />
                Quitar imagen
              </Button>
            </div>
          ) : (
            <FileUploader
              accept="image"
              label="Subir imagen"
              onUploaded={(uploaded, previewUrl) => onAttach(uploaded.attachment_id, { url: previewUrl, filename: uploaded.filename, mime: uploaded.mime_type })}
            />
          )}
          <Input value={content.caption ?? ''} onChange={(event) => onChange({ ...content, caption: event.target.value })} placeholder="Pie de foto (opcional)" aria-label="Pie de foto" />
        </div>
      );

    case 'ATTACHMENT':
      return (
        <div className="space-y-2">
          {block.attachment_id && asset ? (
            <div className="flex items-center gap-2 rounded-sm border border-border px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm">{asset.filename}</span>
              <Button type="button" variant="ghost" size="sm" onClick={onDetach}>
                Quitar
              </Button>
            </div>
          ) : (
            <FileUploader
              label="Subir archivo"
              onUploaded={(uploaded, previewUrl) => onAttach(uploaded.attachment_id, { url: previewUrl, filename: uploaded.filename, mime: uploaded.mime_type })}
            />
          )}
          <Input value={content.label ?? ''} onChange={(event) => onChange({ ...content, label: event.target.value })} placeholder="Cómo se llama el archivo (opcional)" aria-label="Nombre del archivo" />
        </div>
      );

    case 'HEADING':
      return <Input value={content.text ?? ''} onChange={(event) => onChange({ ...content, text: event.target.value })} placeholder="Título de la sección" aria-label="Título de la sección" />;

    case 'PARAGRAPH':
    case 'QUOTE':
      return (
        <Textarea
          rows={4}
          value={content.text ?? ''}
          onChange={(event) => onChange({ ...content, text: event.target.value })}
          placeholder={block.type === 'QUOTE' ? 'Cita' : 'Escribe aquí…'}
          aria-label={block.type === 'QUOTE' ? 'Cita' : 'Texto'}
        />
      );

    case 'CALLOUT':
      return (
        <div className="space-y-2">
          <div className="flex gap-1.5">
            {(['info', 'success', 'warning'] as const).map((tone) => (
              <button
                key={tone}
                type="button"
                onClick={() => onChange({ ...content, tone })}
                aria-pressed={content.tone === tone}
                className={cn('rounded-full px-2.5 py-1 text-xs font-medium', content.tone === tone ? 'bg-accent-soft text-accent' : 'bg-surface-muted text-muted')}
              >
                {tone === 'info' ? 'Información' : tone === 'success' ? 'Positivo' : 'Atención'}
              </button>
            ))}
          </div>
          <Textarea rows={3} value={content.text ?? ''} onChange={(event) => onChange({ ...content, text: event.target.value })} aria-label="Texto del aviso" />
        </div>
      );

    case 'BULLET_LIST':
    case 'NUMBERED_LIST': {
      const items = content.items ?? [''];
      return (
        <div className="space-y-2">
          {items.map((item, index) => (
            <div key={index} className="flex gap-2">
              <Input
                value={item}
                onChange={(event) => {
                  const next = [...items];
                  next[index] = event.target.value;
                  onChange({ ...content, items: next });
                }}
                aria-label={`Elemento ${index + 1}`}
              />
              <Button type="button" variant="ghost" size="icon" aria-label="Quitar elemento" onClick={() => onChange({ ...content, items: items.filter((_, i) => i !== index) })}>
                <Trash2 aria-hidden />
              </Button>
            </div>
          ))}
          <Button type="button" variant="quiet" size="sm" onClick={() => onChange({ ...content, items: [...items, ''] })}>
            <Plus aria-hidden />
            Añadir elemento
          </Button>
        </div>
      );
    }

    case 'LINK':
      return (
        <div className="space-y-2">
          <Input value={content.url ?? ''} onChange={(event) => onChange({ ...content, url: event.target.value })} placeholder="https://…" inputMode="url" aria-label="Dirección del enlace" />
          <Input value={content.label ?? ''} onChange={(event) => onChange({ ...content, label: event.target.value })} placeholder="Texto del enlace (opcional)" aria-label="Texto del enlace" />
        </div>
      );

    case 'SEPARATOR':
      return <p className="text-xs text-muted">Una línea para separar secciones.</p>;

    default:
      return null;
  }
}
