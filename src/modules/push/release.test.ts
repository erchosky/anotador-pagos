import { describe, expect, it, vi } from 'vitest';
import { releasePushSubscription } from './release';

function registration(subscription: { endpoint: string; unsubscribe: () => Promise<boolean> } | null) {
  return { pushManager: { getSubscription: () => Promise.resolve(subscription) } };
}

describe('releasePushSubscription', () => {
  it('logout with a subscription: unsubscribes and reports the endpoint', async () => {
    const unsubscribe = vi.fn(() => Promise.resolve(true));
    const result = await releasePushSubscription({ serviceWorkerReady: Promise.resolve(registration({ endpoint: 'https://push.example/e1', unsubscribe })) });
    expect(result).toEqual({ endpoint: 'https://push.example/e1', unsubscribed: true });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('logout without a subscription: nothing to do, nothing thrown', async () => {
    await expect(releasePushSubscription({ serviceWorkerReady: Promise.resolve(registration(null)) })).resolves.toEqual({ endpoint: null, unsubscribed: false });
  });

  it('logout when unsubscribe fails: still reports the endpoint so the server can forget it', async () => {
    const result = await releasePushSubscription({
      serviceWorkerReady: Promise.resolve(registration({ endpoint: 'https://push.example/e2', unsubscribe: () => Promise.reject(new Error('gone')) })),
    });
    expect(result).toEqual({ endpoint: 'https://push.example/e2', unsubscribed: false });
  });

  it('no push API at all (or a worker that never answers): resolves within the timeout', async () => {
    await expect(releasePushSubscription({})).resolves.toEqual({ endpoint: null, unsubscribed: false });
    const never = new Promise<never>(() => undefined);
    const started = Date.now();
    await expect(releasePushSubscription({ serviceWorkerReady: never, timeoutMs: 30 })).resolves.toEqual({ endpoint: null, unsubscribed: false });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('a worker that throws: swallowed', async () => {
    await expect(releasePushSubscription({ serviceWorkerReady: Promise.reject(new Error('no worker')) })).resolves.toEqual({ endpoint: null, unsubscribed: false });
  });
});
