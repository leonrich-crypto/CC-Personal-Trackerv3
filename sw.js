// Service worker for the Credit Card Payoff Tracker.
// - Opens offline: keeps a copy of the page, but always prefers the live version.
// - Shows due-date reminders sent by the cc-push Worker, even when the app is closed.

const CACHE = 'payoff-tracker-v8';
const SHELL = ['./', './index.html'];
// The chart library: a fixed version, so the saved copy never goes stale and charts work offline
const CHART = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.js';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Network first for the page itself, so updates show up right away;
// fall back to the saved copy when offline. Everything else goes straight to the network.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.url === CHART) {
    event.respondWith(caches.match(CHART).then(hit => hit || fetch(req).then(res => {
      if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(CHART, copy)).catch(() => {}); }
      return res;
    })));
    return;
  }
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode !== 'navigate') return;
  event.respondWith((async () => {
    try {
      // no-cache: always ask GitHub whether the page changed (it says to reuse it for 10 minutes).
      const fresh = await fetch(req, { cache: 'no-cache' });
      // Keep only a good copy of the app itself: never an error page or another file on the site.
      const path = new URL(req.url).pathname, root = new URL(self.registration.scope).pathname;
      const isApp = path === root || path === root + 'index.html';
      if (isApp && !fresh.ok) return (await caches.match('./index.html')) || fresh;
      if (isApp) { const copy = fresh.clone(); caches.open(CACHE).then(c => c.put('./index.html', copy)).catch(() => {}); }
      return fresh;
    } catch (e) {
      return (await caches.match('./index.html')) || (await caches.match('./')) || Response.error();
    }
  })());
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { title: 'Payoff Tracker', body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'Payoff Tracker';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    tag: data.tag || 'payoff-reminder',
    renotify: true,
    data: { url: data.url || './' }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || './', self.registration.scope).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope)) { c.postMessage({ type: 'open-url', url: target }); await c.focus(); return; }
    }
    await self.clients.openWindow(target);
  })());
});
