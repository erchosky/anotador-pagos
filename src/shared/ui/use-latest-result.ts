'use client';

import { useEffect, useState } from 'react';

/**
 * Applies the answer to the newest question, and throws the rest away.
 *
 * The payment form asked the server how a given amount would be split across
 * the outstanding weeks. Typing `75` and quickly correcting it to `150` sent
 * two requests, and nothing said which answer belonged to which question: if
 * the first reply arrived second — which is ordinary on a slow connection, and
 * not rare on a fast one — the form showed the split for 75 € underneath an
 * amount of 150 €, with no indication that anything was wrong.
 *
 * Every call takes a ticket. A result is applied only if its ticket is still
 * the last one issued, so a late answer to an abandoned question is dropped
 * rather than believed. Nothing depends on responses arriving in order.
 */
export function createLatestOnly() {
  let issued = 0;

  return {
    /**
     * Runs `producer` and calls `apply` only if no newer run started meanwhile.
     * Rejections are surfaced to the caller; a stale rejection is dropped for
     * the same reason a stale result is.
     */
    async run<T>(producer: () => Promise<T>, apply: (value: T) => void): Promise<void> {
      const ticket = ++issued;
      let value: T;
      try {
        value = await producer();
      } catch (error) {
        if (ticket === issued) throw error;
        return;
      }
      if (ticket === issued) apply(value);
    },

    /** Abandons whatever is in flight, e.g. when the field is cleared. */
    cancel(): void {
      issued += 1;
    },
  };
}

export type LatestOnly = ReturnType<typeof createLatestOnly>;

/**
 * The same thing, tied to a component's lifetime.
 *
 * Held in state with a lazy initialiser rather than in a ref: it is created
 * once, it is stable for the life of the component, and unlike a ref it may be
 * read during render.
 */
export function useLatestOnly(): LatestOnly {
  const [latest] = useState(createLatestOnly);
  useEffect(() => () => latest.cancel(), [latest]);
  return latest;
}
