'use client';

import { useState, useTransition } from 'react';
import { LogOut } from 'lucide-react';
import { Button } from '@/shared/ui';
import { releasePushSubscription } from '@/modules/push/release';
import { signOutAction } from '../actions';

/**
 * Salir: drop this browser's push subscription, then sign out. The first step
 * is best-effort and bounded; the second always happens.
 */
export function SignOutButton() {
  const [pending, startTransition] = useTransition();
  const [releasing, setReleasing] = useState(false);

  const signOut = async () => {
    setReleasing(true);
    let endpoint: string | null = null;
    try {
      ({ endpoint } = await releasePushSubscription());
    } catch {
      endpoint = null;
    } finally {
      setReleasing(false);
    }
    startTransition(async () => {
      await signOutAction(endpoint);
    });
  };

  const busy = pending || releasing;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void signOut();
      }}
    >
      <Button type="submit" variant="secondary" size="sm" disabled={busy}>
        <LogOut aria-hidden />
        {busy ? 'Saliendo…' : 'Salir'}
      </Button>
    </form>
  );
}
