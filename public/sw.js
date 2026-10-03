/*
 * Service worker.
 *
 * Deliberately narrow: it caches the shell (static assets and an offline page)
 * and nothing else. Every HTML page in this app is personalised — someone's
 * balances, someone's payments — so caching pages would put private data in a
 * store that outlives the session for the sake of a nicety. Installability and
 * a decent offline message are worth having; a cached dashboard is not
 * (STORAGE_POLICY, §168, §169).
 */

// v2 (2026-09-27): new logo. The old cache holds the old icons forever.
const CACHE = 'anotador-shell-v2';
const OFFLINE_URL = '/sin-conexion';

const SHELL = [OFFLINE_URL, '/icons/icon-192.png', '/icons/icon-512.png', '/icons/logo-256.png', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never touch the API, uploads or auth: those must always hit the network.
  if (url.pathname.startsWith('/api/')) return;

  // Navigations: network only, with an offline page when the network is gone.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(OFFLINE_URL).then((cached) => cached ?? new Response('Sin conexión', { status: 503 })),
      ),
    );
    return;
  }

  // Immutable build assets: cache them, they are content-hashed.
  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ??
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});

// Web Push (0049). The payload is a title, a line and a path; since 0064 the
// line carries the amount, by the OWNER's choice (`src/modules/push/payload.ts`).
// The tap opens the app at the path, reusing a window that is already open.
self.addEventListener('push', (event) => {
  let data = { title: 'Anotador Pagos', body: 'Tienes una novedad.', url: '/', tag: undefined };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch {
    // A payload we cannot read still deserves a generic notification.
  }
  const url = sameOriginPath(data.url);
  // The number on the installed app's icon, where the platform has one.
  const count = typeof data.badge === 'number' && data.badge >= 0 ? data.badge : null;
  const badge =
    count !== null && self.navigator && typeof self.navigator.setAppBadge === 'function'
      ? (count > 0 ? self.navigator.setAppBadge(count) : self.navigator.clearAppBadge()).catch(() => undefined)
      : Promise.resolve();
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(data.title, {
        body: data.body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        tag: data.tag,
        data: { url },
      }),
      badge,
    ]),
  );
});

/**
 * A tap opens this app and nothing else. `/\\host` or `/%5Chost` pass a
 * «starts with / but not //» test and still resolve to another origin, so the
 * resolved URL is what is checked (the server sends clean paths since the
 * audit of 2026-09-26; this is the last line).
 */
function sameOriginPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/';
  try {
    const resolved = new URL(value, self.location.origin);
    return resolved.origin === self.location.origin ? resolved.pathname + resolved.search + resolved.hash : '/';
  } catch {
    return '/';
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(sameOriginPath(event.notification.data && event.notification.data.url), self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => client.url.startsWith(self.location.origin));
      if (open) return open.navigate(url).then((client) => client && client.focus());
      return self.clients.openWindow(url);
    }),
  );
});
