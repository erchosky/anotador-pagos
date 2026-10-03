import { Info, Paperclip, TriangleAlert, CircleCheck, ExternalLink } from 'lucide-react';
import { cn } from '@/shared/ui';
import type { BlockContent, ReportBlock } from '../types';
import { Gallery } from './gallery';

const CALLOUT_TONES = {
  info: { className: 'bg-info-soft text-info', icon: Info },
  success: { className: 'bg-positive-soft text-positive', icon: CircleCheck },
  warning: { className: 'bg-warning-soft text-warning', icon: TriangleAlert },
} as const;

/**
 * Only `http(s)` and `mailto` become anchors. The OWNER types the address,
 * but a `javascript:` URL saved once would run on the CLIENT's phone forever.
 */
function safeHref(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function Paragraph({ content }: { content: BlockContent }) {
  return <p className="whitespace-pre-wrap text-base leading-relaxed text-text">{content.text}</p>;
}

/**
 * Renders published or draft content. Blocks are structured data, never HTML,
 * so there is nothing to sanitise and no `dangerouslySetInnerHTML` anywhere
 * (SECURITY.md §1).
 */
export function BlockRenderer({
  blocks,
  attachmentUrls = {},
  className,
}: {
  blocks: ReportBlock[];
  attachmentUrls?: Record<string, { url: string; filename: string; mime: string }>;
  className?: string;
}) {
  // Consecutive GALLERY blocks sharing a gallery id are one grid.
  const groups: Array<ReportBlock | ReportBlock[]> = [];
  for (const block of blocks) {
    const last = groups[groups.length - 1];
    if (block.type === 'GALLERY' && Array.isArray(last) && last[0]!.content?.gallery === block.content?.gallery) {
      last.push(block);
    } else if (block.type === 'GALLERY') {
      groups.push([block]);
    } else {
      groups.push(block);
    }
  }

  return (
    <div className={cn('space-y-4', className)}>
      {groups.map((entry) => {
        if (Array.isArray(entry)) {
          const images = entry
            .map((block) => {
              const asset = block.attachment_id ? attachmentUrls[block.attachment_id] : undefined;
              return asset ? { id: block.id, url: asset.url, caption: block.content?.caption ?? '', filename: asset.filename } : null;
            })
            .filter((image): image is NonNullable<typeof image> => image !== null);
          return images.length > 0 ? (
            <Gallery key={entry[0]!.id} images={images} />
          ) : (
            <p key={entry[0]!.id} className="text-sm text-faint">
              Galería no disponible.
            </p>
          );
        }
        const block = entry;
        const content = block.content ?? {};
        const asset = block.attachment_id ? attachmentUrls[block.attachment_id] : undefined;

        switch (block.type) {
          case 'HEADING':
            return (
              <h3 key={block.id} className="pt-2 text-md font-semibold tracking-tight">
                {content.text}
              </h3>
            );

          case 'PARAGRAPH':
            return <Paragraph key={block.id} content={content} />;

          case 'BULLET_LIST':
            return (
              <ul key={block.id} className="list-disc space-y-1 pl-5 text-base leading-relaxed">
                {(content.items ?? []).map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            );

          case 'NUMBERED_LIST':
            return (
              <ol key={block.id} className="list-decimal space-y-1 pl-5 text-base leading-relaxed">
                {(content.items ?? []).map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ol>
            );

          case 'QUOTE':
            return (
              <blockquote key={block.id} className="border-l-2 border-border pl-4 text-base italic text-muted">
                {content.text}
              </blockquote>
            );

          case 'CALLOUT': {
            const tone = CALLOUT_TONES[content.tone ?? 'info'];
            const Icon = tone.icon;
            return (
              <div key={block.id} className={cn('flex gap-2.5 rounded-md px-3 py-2.5 text-sm', tone.className)}>
                <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                <p className="whitespace-pre-wrap">{content.text}</p>
              </div>
            );
          }

          case 'LINK': {
            const href = safeHref(content.url);
            return href ? (
              <a
                key={block.id}
                href={href}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex items-center gap-1.5 text-base font-medium text-accent underline underline-offset-2"
              >
                {content.label || content.url}
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            ) : (
              <p key={block.id} className="text-base text-muted">
                {content.label || content.url}
              </p>
            );
          }

          case 'SEPARATOR':
            return <hr key={block.id} className="border-border" />;

          case 'IMAGE':
            return asset ? (
              <figure key={block.id} className="space-y-1.5">
                {/* Signed, short-lived URL resolved server-side (STORAGE_POLICY). */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={asset.url}
                  alt={content.caption ?? asset.filename}
                  loading="lazy"
                  className="w-full rounded-lg border border-border"
                />
                {content.caption ? (
                  <figcaption className="text-xs text-muted">{content.caption}</figcaption>
                ) : null}
              </figure>
            ) : (
              <p key={block.id} className="text-sm text-faint">
                Imagen no disponible.
              </p>
            );

          case 'ATTACHMENT':
            return asset ? (
              <a
                key={block.id}
                href={asset.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2.5 rounded-md border border-border px-3 py-2.5 text-sm hover:bg-surface-muted"
              >
                <Paperclip aria-hidden className="size-4 text-muted" />
                <span className="min-w-0 flex-1 truncate">{content.label || asset.filename}</span>
              </a>
            ) : (
              <p key={block.id} className="text-sm text-faint">
                Archivo no disponible.
              </p>
            );

          default:
            return null;
        }
      })}
    </div>
  );
}
