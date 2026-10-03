'use client';

import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Button } from '@/shared/ui';

export interface GalleryImage {
  id: string;
  url: string;
  caption: string;
  filename: string;
}

/**
 * A run of GALLERY blocks rendered as an adaptive grid, with a lightbox that
 * steps through the images with the arrow keys (§14.7).
 */
export function Gallery({ images }: { images: GalleryImage[] }) {
  const [index, setIndex] = useState<number | null>(null);
  const open = index !== null;
  const current = index !== null ? images[index] : undefined;

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') setIndex((i) => (i === null ? i : (i + 1) % images.length));
      if (event.key === 'ArrowLeft') setIndex((i) => (i === null ? i : (i - 1 + images.length) % images.length));
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, images.length]);

  const columns = images.length === 1 ? 'grid-cols-1' : images.length === 2 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3';

  return (
    <figure className="space-y-1.5">
      <ul className={`grid gap-2 ${columns}`} data-testid="gallery">
        {images.map((image, i) => (
          <li key={image.id}>
            <button
              type="button"
              onClick={() => setIndex(i)}
              className="block w-full overflow-hidden rounded-md border border-border focus-visible:ring-2 focus-visible:ring-accent"
              aria-label={`Ampliar ${image.caption || image.filename}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image.url} alt={image.caption || image.filename} loading="lazy" className="aspect-[4/3] w-full object-cover" />
            </button>
          </li>
        ))}
      </ul>

      <Dialog.Root open={open} onOpenChange={(next) => !next && setIndex(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/85" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed inset-0 z-50 flex flex-col items-center justify-center p-4 focus:outline-none"
            onClick={() => setIndex(null)}
          >
            <Dialog.Title className="sr-only">{current?.caption || current?.filename || 'Imagen'}</Dialog.Title>
            {current ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={current.url}
                alt={current.caption || current.filename}
                className="max-h-[85vh] max-w-full rounded-md object-contain"
                onClick={(event) => event.stopPropagation()}
              />
            ) : null}
            {current?.caption ? <p className="mt-3 text-center text-sm text-white/80">{current.caption}</p> : null}
            <p className="mt-1 text-xs text-white/60 tabular">
              {index !== null ? index + 1 : 0} / {images.length}
            </p>
            <div className="absolute inset-x-0 top-3 flex justify-end px-3">
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" size="icon" aria-label="Cerrar" className="text-white hover:bg-white/10 hover:text-white">
                  <X aria-hidden />
                </Button>
              </Dialog.Close>
            </div>
            {images.length > 1 ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Anterior"
                  className="absolute left-2 top-1/2 -translate-y-1/2 text-white hover:bg-white/10 hover:text-white"
                  onClick={(event) => {
                    event.stopPropagation();
                    setIndex((i) => (i === null ? i : (i - 1 + images.length) % images.length));
                  }}
                >
                  <ChevronLeft aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Siguiente"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-white hover:bg-white/10 hover:text-white"
                  onClick={(event) => {
                    event.stopPropagation();
                    setIndex((i) => (i === null ? i : (i + 1) % images.length));
                  }}
                >
                  <ChevronRight aria-hidden />
                </Button>
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </figure>
  );
}
