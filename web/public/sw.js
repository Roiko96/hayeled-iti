// Service worker: push notifications + a minimal offline shell.
const SHELL = 'hayeled-shell-v2';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.add('/')).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// Pages: network first, cached shell when offline. The API is never cached.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.mode !== 'navigate' || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => { if (res.ok && url.pathname === '/') caches.open(SHELL).then((c) => c.put('/', res.clone())); return res.clone(); })
      .catch(() => caches.match('/').then((r) => r || Response.error())),
  );
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { /* not JSON */ }
  const urgent = d.level === 'alarm' || d.level === 'ask';
  e.waitUntil(
    self.registration.showNotification(d.title || 'הילד איתי', {
      body: d.body || '',
      tag: d.tag || 'hayeled',
      renotify: urgent,
      requireInteraction: urgent,
      silent: d.level === 'ok' || d.level === 'info' ? true : undefined,
      vibrate: d.level === 'alarm' ? [500, 200, 500, 200, 500, 200, 900] : d.level === 'ask' ? [300, 150, 300] : undefined,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      dir: 'rtl',
      lang: 'he',
      timestamp: d.ts,
      data: { url: '/' },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) if ('focus' in c) return c.focus();
      return self.clients.openWindow(e.notification.data?.url || '/');
    }),
  );
});
