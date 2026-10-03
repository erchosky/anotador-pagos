/**
 * Let go of this browser's push subscription before signing out.
 *
 * A subscription belongs to the browser, the row belongs to the person. Until
 * 2026-09-16 signing out left both in place, so the next person to sign in on
 * the same phone — the CLIENT after the OWNER — could receive the OWNER's
 * nudges. Now signing out unsubscribes the browser and tells the server to
 * forget the endpoint, and none of it may stop the sign-out: no push support,
 * a worker that never answers, a subscription already gone, a network that is
 * down — every step is optional and bounded in time.
 */

export interface PushRelease {
  /** The endpoint that was registered here, so the server can forget it. */
  endpoint: string | null;
  /** Whether the browser's own subscription was dropped. */
  unsubscribed: boolean;
}

interface PushSubscriptionLike {
  endpoint: string;
  unsubscribe(): Promise<boolean>;
}

interface PushRegistrationLike {
  pushManager: { getSubscription(): Promise<PushSubscriptionLike | null> };
}

export interface PushEnvironment {
  serviceWorkerReady?: Promise<PushRegistrationLike> | undefined;
  /** Milliseconds to wait for the worker and the push service; default 2500. */
  timeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('push: timed out')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** What the current browser offers, or nothing when it has no push. */
export function browserPushEnvironment(): PushEnvironment {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || typeof window === 'undefined' || !('PushManager' in window)) {
    return {};
  }
  return { serviceWorkerReady: navigator.serviceWorker.ready as unknown as Promise<PushRegistrationLike> };
}

/** Never throws; never takes longer than the timeout. */
export async function releasePushSubscription(env: PushEnvironment = browserPushEnvironment()): Promise<PushRelease> {
  const result: PushRelease = { endpoint: null, unsubscribed: false };
  if (!env.serviceWorkerReady) return result;
  const timeoutMs = env.timeoutMs ?? 2500;

  let subscription: PushSubscriptionLike | null;
  try {
    const registration = await withTimeout(env.serviceWorkerReady, timeoutMs);
    subscription = await withTimeout(registration.pushManager.getSubscription(), timeoutMs);
  } catch {
    return result;
  }
  if (!subscription) return result;

  result.endpoint = subscription.endpoint;
  try {
    result.unsubscribed = await withTimeout(subscription.unsubscribe(), timeoutMs);
  } catch {
    result.unsubscribed = false;
  }
  return result;
}
