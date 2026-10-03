'use client';

import { useState } from 'react';

/**
 * Reacts to a new `useActionState` result **during render**, which is the
 * supported way to adjust local state from a changed input — an effect that
 * calls `setState` synchronously causes a cascading render and is flagged by
 * `react-hooks/set-state-in-effect`.
 *
 * Only state adjustments belong here. Side effects that talk to the outside
 * world (toasts, navigation, resetting a DOM form) stay in a `useEffect`.
 */
export function useActionOutcome<TState extends { status: string }>(
  state: TState,
  adjust: (state: TState) => void,
): void {
  const [seen, setSeen] = useState<TState>(state);

  if (seen !== state) {
    setSeen(state);
    adjust(state);
  }
}
