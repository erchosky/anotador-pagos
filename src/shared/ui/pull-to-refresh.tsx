'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { RotateCw } from 'lucide-react';
import { cn } from './cn';

/** How far down, in px, the finger has to travel for a refresh. */
const THRESHOLD = 72;

function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/**
 * Pull down from the top to refresh, only in the installed app: a browser
 * tab has its own pull-to-refresh, an installed PWA on iPhone has none. The
 * refresh is `router.refresh()`: the page's data again, without a reload.
 */
export function PullToRefresh() {
  const router = useRouter();
  const [pull, setPull] = useState(0);
  const [refreshing, startRefresh] = useTransition();
  const start = useRef<number | null>(null);
  const distance = useRef(0);

  useEffect(() => {
    if (!isStandalone()) return;

    const onStart = (event: TouchEvent) => {
      start.current = window.scrollY <= 0 && event.touches.length === 1 ? event.touches[0]!.clientY : null;
      distance.current = 0;
    };
    const onMove = (event: TouchEvent) => {
      if (start.current === null) return;
      const delta = event.touches[0]!.clientY - start.current;
      if (delta <= 0 || window.scrollY > 0) {
        distance.current = 0;
        setPull(0);
        return;
      }
      // Resistance: the indicator follows the finger at half speed.
      distance.current = Math.min(delta / 2, THRESHOLD * 1.4);
      setPull(distance.current);
    };
    const onEnd = () => {
      if (start.current !== null && distance.current >= THRESHOLD) startRefresh(() => router.refresh());
      start.current = null;
      distance.current = 0;
      setPull(0);
    };

    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: true });
    window.addEventListener('touchend', onEnd, { passive: true });
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
    };
  }, [router]);

  const visible = pull > 8 || refreshing;
  if (!visible) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center pt-safe"
      style={{ transform: `translateY(${refreshing ? 16 : Math.max(pull - 24, 0)}px)` }}
    >
      <span className="flex size-9 items-center justify-center rounded-full border border-border bg-surface shadow-sm">
        <RotateCw
          aria-hidden
          className={cn('size-4 text-accent', refreshing && 'animate-spin')}
          style={refreshing ? undefined : { transform: `rotate(${(pull / THRESHOLD) * 270}deg)`, opacity: Math.min(pull / THRESHOLD, 1) }}
        />
        <span className="sr-only">{refreshing ? 'Actualizando…' : 'Suelta para actualizar'}</span>
      </span>
    </div>
  );
}
