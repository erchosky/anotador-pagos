'use client';

import { startTransition, useActionState, useEffect, useState } from 'react';
import { BellOff, BellRing } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/shared/ui';
import { removePushSubscriptionAction, savePushSubscriptionAction } from '../actions';

function toKey(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

/**
 * Opt in or out of push on this device (Feature B). Only rendered when the
 * installation has VAPID keys; hides itself where the browser has no push.
 */
export function PushToggle({ publicKey }: { publicKey: string }) {
  // Resolved once the service worker is ready; `undefined` until then.
  const [endpoint, setEndpoint] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [saveState, save] = useActionState(savePushSubscriptionAction, { status: 'idle' as const });
  const [removeState, remove] = useActionState(removePushSubscriptionAction, { status: 'idle' as const });

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
    let cancelled = false;
    // Asynchronous by nature: the state is set when the worker answers, not
    // synchronously inside the effect.
    void navigator.serviceWorker.ready
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => {
        if (!cancelled) setEndpoint(subscription?.endpoint ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    for (const state of [saveState, removeState]) {
      if (state.status === 'error') toast.error(state.message);
      if (state.status === 'success' && state.message) toast.success(state.message);
    }
  }, [saveState, removeState]);

  // No push here (unsupported browser, or the worker never answered): show nothing.
  if (endpoint === undefined) return null;

  const enable = async () => {
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        toast.error('El navegador no ha dado permiso para avisos.');
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: toKey(publicKey) as BufferSource,
      });
      const json = subscription.toJSON();
      const data = new FormData();
      data.set('endpoint', subscription.endpoint);
      data.set('p256dh', json.keys?.p256dh ?? '');
      data.set('auth', json.keys?.auth ?? '');
      data.set('userAgent', navigator.userAgent.slice(0, 300));
      startTransition(() => save(data));
      setEndpoint(subscription.endpoint);
    } catch {
      toast.error('No se han podido activar los avisos en este dispositivo.');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      const current = subscription?.endpoint ?? endpoint;
      await subscription?.unsubscribe();
      if (current) {
        const data = new FormData();
        data.set('endpoint', current);
        startTransition(() => remove(data));
      }
      setEndpoint(null);
    } finally {
      setBusy(false);
    }
  };

  return endpoint ? (
    <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void disable()}>
      <BellOff aria-hidden />
      Desactivar avisos aquí
    </Button>
  ) : (
    <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void enable()}>
      <BellRing aria-hidden />
      Activar avisos en este dispositivo
    </Button>
  );
}
