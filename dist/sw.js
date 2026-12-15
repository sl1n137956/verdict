// Verdict pick alerts. The page never caches through this worker; it only shows pushed picks.
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { data = { body: event.data?.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Verdict pick', {
    body: data.body || '', icon: 'icon-192.png', badge: 'icon-192.png', data: { url: data.url || './#models' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || './#models', self.registration.scope).href;
  event.waitUntil((async () => {
    const open = (await clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (open) { await open.focus(); return open.navigate(url); }
    return clients.openWindow(url);
  })());
});
