'use client';

import { useEffect } from 'react';

/** «(3) » in front of a title; nothing at zero. Capped like the nav's «9+», at 99+. */
const PREFIX = /^\(\d+\+?\)\s/;

export function titleWithCount(title: string, count: number): string {
  const bare = title.replace(PREFIX, '');
  if (count <= 0) return bare;
  return `(${count > 99 ? '99+' : count}) ${bare}`;
}

type BadgingNavigator = Navigator & {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

/**
 * Unread notices where they are seen without opening the app: in front of the
 * tab's title («(2) Cuotas · Anotador Pagos») and as the number on the
 * installed app's icon (Badging API: Chrome/Edge, and iOS 16.4+ once added to
 * the home screen). Renders nothing.
 *
 * Next sets the title on every navigation, so the prefix is put back whenever
 * the `<title>` changes; writing the same title again changes nothing, which is
 * what keeps the observer from looping.
 */
export function AttentionBadge({ count }: { count: number }) {
  useEffect(() => {
    const apply = () => {
      const next = titleWithCount(document.title, count);
      if (next !== document.title) document.title = next;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });

    const badging = navigator as BadgingNavigator;
    try {
      const pending = count > 0 ? badging.setAppBadge?.(count) : badging.clearAppBadge?.();
      void pending?.catch(() => undefined);
    } catch {
      // No permission, or not installed: the title is enough.
    }

    return () => {
      observer.disconnect();
      document.title = titleWithCount(document.title, 0);
    };
  }, [count]);

  return null;
}
