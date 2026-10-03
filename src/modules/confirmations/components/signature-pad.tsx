'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Eraser } from 'lucide-react';
import { Button, cn } from '@/shared/ui';

/** A point as fractions of the pad's box, so it is independent of its size. */
interface Point {
  x: number;
  y: number;
}

/**
 * A short, soft tick when a finger or pencil finishes a stroke: the pad
 * answers the hand. Android browsers vibrate; Safari on iOS has no
 * `navigator.vibrate`, and a mouse gets nothing — both are silently fine.
 */
function hapticTick(pointerType: string): void {
  if (pointerType === 'mouse' || typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(12);
  } catch {
    // A browser that refuses (no user activation, a policy) changes nothing.
  }
}

/**
 * A signature pad, in about a hundred lines of canvas.
 *
 * Pointer events cover finger, pencil and mouse in one code path, so this works
 * the same on an iPhone, an iPad and a laptop without a library (§12). The
 * canvas is drawn at device resolution and quadratic curves smooth the jitter a
 * finger produces at speed.
 */
export function SignaturePad({
  onChange,
  disabled = false,
  className,
}: {
  /** Receives a PNG blob whenever the drawing changes, or null once cleared. */
  onChange: (signature: Blob | null) => void;
  disabled?: boolean;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<Point | null>(null);
  // The signature as strokes in fractions of the box, so a rotation, a
  // browser bar that hides, or a different pixel ratio only re-renders it —
  // nothing is rasterised and rescaled, nothing is lost.
  const strokes = useRef<Point[][]>([]);
  const size = useRef<{ width: number; height: number; ratio: number }>({ width: 0, height: 0, ratio: 1 });
  const [hasInk, setHasInk] = useState(false);

  const context = useCallback((): CanvasRenderingContext2D | null => {
    const canvas = canvasRef.current;
    return canvas?.getContext('2d') ?? null;
  }, []);

  const emit = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => onChange(blob), 'image/png');
  }, [onChange]);

  /** Replays every stroke at the current box size. */
  const render = useCallback(() => {
    const ctx = context();
    const { width, height } = size.current;
    if (!ctx || width === 0) return;
    ctx.clearRect(0, 0, width, height);
    for (const stroke of strokes.current) {
      if (stroke.length === 0) continue;
      const first = stroke[0]!;
      ctx.beginPath();
      ctx.moveTo(first.x * width, first.y * height);
      for (let i = 1; i < stroke.length; i += 1) {
        const from = stroke[i - 1]!;
        const to = stroke[i]!;
        const mid = { x: ((from.x + to.x) / 2) * width, y: ((from.y + to.y) / 2) * height };
        ctx.quadraticCurveTo(from.x * width, from.y * height, mid.x, mid.y);
      }
      ctx.stroke();
    }
  }, [context]);

  /** Matches the backing store to the CSS box so strokes are not blurry. */
  const resize = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = context();
    if (!canvas || !ctx) return;

    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const current = size.current;
    if (current.width === rect.width && current.height === rect.height && current.ratio === ratio) return;

    // Setting the size clears the canvas and its transform; the strokes are
    // drawn again below, so the signature survives.
    canvas.width = Math.round(rect.width * ratio);
    canvas.height = Math.round(rect.height * ratio);
    ctx.scale(ratio, ratio);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#111318';
    size.current = { width: rect.width, height: rect.height, ratio };

    if (strokes.current.length > 0) {
      render();
      emit();
    }
  }, [context, emit, render]);

  useEffect(() => {
    resize();
    // One observer for the box (rotation, a browser bar hiding, a layout
    // change) and the window events for the pixel ratio; installed once.
    const canvas = canvasRef.current;
    const observer = typeof ResizeObserver !== 'undefined' && canvas ? new ResizeObserver(() => resize()) : null;
    observer?.observe(canvas!);
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('orientationchange', resize);
    };
  }, [resize]);

  const pointAt = (event: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
  };

  const start = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawing.current = true;
    const point = pointAt(event);
    last.current = point;
    strokes.current.push([point]);
  };

  const move = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || disabled) return;
    const ctx = context();
    const from = last.current;
    if (!ctx || !from) return;

    const to = pointAt(event);
    const { width, height } = size.current;
    const mid = { x: ((from.x + to.x) / 2) * width, y: ((from.y + to.y) / 2) * height };

    ctx.beginPath();
    ctx.moveTo(from.x * width, from.y * height);
    ctx.quadraticCurveTo(from.x * width, from.y * height, mid.x, mid.y);
    ctx.stroke();

    last.current = to;
    strokes.current[strokes.current.length - 1]?.push(to);
    if (!hasInk) setHasInk(true);
  };

  const end = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    drawing.current = false;
    last.current = null;
    // A tap without movement leaves no ink.
    const tap = (strokes.current[strokes.current.length - 1]?.length ?? 0) < 2;
    if (tap) strokes.current.pop();
    if (strokes.current.length === 0) {
      setHasInk(false);
      onChange(null);
      return;
    }
    if (!tap) hapticTick(event.pointerType);
    emit();
  };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = context();
    if (!canvas || !ctx) return;
    strokes.current = [];
    ctx.clearRect(0, 0, size.current.width, size.current.height);
    setHasInk(false);
    onChange(null);
  };

  return (
    <div className={cn('space-y-2', className)}>
      <div className="relative">
        <canvas
          ref={canvasRef}
          // Tall enough to sign comfortably with a finger (§43).
          className={cn(
            'h-44 w-full rounded-md border border-border bg-white sm:h-52',
            disabled ? 'opacity-60' : 'cursor-crosshair touch-none',
          )}
          aria-label="Área de firma"
          role="img"
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onPointerLeave={end}
        />

        {!hasInk ? (
          <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-[#9aa1ad]">
            Firma aquí con el dedo
          </p>
        ) : null}
      </div>

      <div className="flex items-center justify-between">
        <p className="text-xs text-muted" aria-live="polite">
          {hasInk ? 'Firma lista.' : 'Todavía no has firmado.'}
        </p>
        <Button type="button" variant="ghost" size="sm" onClick={clear} disabled={disabled || !hasInk}>
          <Eraser aria-hidden />
          Borrar y repetir
        </Button>
      </div>
    </div>
  );
}
