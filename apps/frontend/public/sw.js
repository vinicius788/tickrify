/*
 * Service worker da Tickrify (30/11/2026): SO notificacao. Nao guarda nada em
 * cache e nao intercepta requisicao, de proposito: cache aqui serviria bundle
 * velho depois de deploy. O texto da notificacao vem cifrado do servidor
 * (apps/backend/src/modules/push/web-push.ts).
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Tickrify';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      icon: '/app-icon-192.png',
      badge: '/app-icon-192.png',
      data: { url: typeof data.url === 'string' ? data.url : '/dashboard' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // So abre endereco do proprio site.
  let target = new URL('/dashboard', self.location.origin).href;
  try {
    const url = new URL(event.notification.data && event.notification.data.url, self.location.origin);
    if (url.origin === self.location.origin) target = url.href;
  } catch (e) {
    /* fica no painel */
  }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const w of windows) {
        if (new URL(w.url).origin === self.location.origin && 'navigate' in w) {
          return w.focus().then(() => w.navigate(target));
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
