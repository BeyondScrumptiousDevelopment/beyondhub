'use strict';
// Shows Beyond Hub notifications and opens the right page when one is tapped.

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Beyond Hub', {
    body: data.body || '',
    tag: data.tag || undefined,
    icon: '/brand/icon-192.png',
    badge: '/brand/icon-192.png',
    data: { url: data.url || '#/home' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const hash = String((event.notification.data && event.notification.data.url) || '#/home');
  // Only pages inside the hub can be opened.
  const target = new URL('/' + (hash.startsWith('#') ? hash : '#/home'), self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin) {
        await client.focus();
        return client.navigate(target);
      }
    }
    return self.clients.openWindow(target);
  })());
});
