/*
 * Service worker da Tickrify (30/11/2026): notificacao e print compartilhado.
 * NAO faz cache de pagina nem de bundle, de proposito (serviria versao velha
 * depois de deploy). So intercepta o POST /share-target do Android: guarda a
 * imagem em `tk-share` (repasse para a pagina, apagado ao usar) e abre
 * /dashboard/new?shared=1 (lib/push.ts). O texto da notificacao vem cifrado do
 * servidor (apps/backend/src/modules/push/web-push.ts).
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

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.origin !== self.location.origin || url.pathname !== '/share-target') return;
  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData();
        const file = form.getAll('chart').find((f) => f && typeof f !== 'string' && /^image\/(png|jpeg|webp)$/.test(f.type));
        if (file) {
          const cache = await caches.open('tk-share');
          await cache.put(
            '/shared-chart',
            new Response(file, { headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name || 'chart.png') } }),
          );
        }
      } catch (e) {
        /* abre a tela de envio vazia */
      }
      return Response.redirect(new URL('/dashboard/new?shared=1', self.location.origin).href, 303);
    })(),
  );
});
