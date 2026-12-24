// Makes Split work offline and lets other apps share a receipt into it.
// The build fills in the two values below.
const VERSION = '__VERSION__';
const FILES = __FILES__;
const APP = 'split-app-' + VERSION;
const OCR = 'split-ocr-1';
const SHARED = 'split-shared';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('split-app-') && k !== APP).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function takeShare(request) {
  const cache = await caches.open(SHARED);
  try {
    const form = await request.formData();
    const image = form.get('receipt');
    const text = ['title', 'text', 'url'].map(k => form.get(k)).filter(x => typeof x === 'string' && x).join('\n');
    if (image && typeof image !== 'string') await cache.put('./shared-image', new Response(image, { headers: { 'content-type': image.type } }));
    await cache.put('./shared-text', new Response(text));
  } catch {
    // Open the receipt page anyway, where the image can be picked by hand.
  }
  return Response.redirect(new URL('./#/receipt?shared=1', self.registration.scope).href, 303);
}

// Tapping an alert opens what it is about.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const to = new URL('./#' + (e.notification.data?.link ?? '/activity'), self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async list => {
    const open = list[0];
    if (!open) return self.clients.openWindow(to);
    await open.navigate(to).catch(() => {});
    return open.focus();
  }));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/__/')) return;
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) return e.respondWith(takeShare(e.request));
  if (e.request.method !== 'GET') return;

  // Opening the app: newest version when online, the saved one when offline or slow.
  if (e.request.mode === 'navigate') {
    const saved = () => caches.open(APP).then(c => c.match('./index.html', { ignoreVary: true }));
    const slow = new Promise(done => setTimeout(done, 3000)).then(saved);
    const fresh = fetch(e.request).then(r => (r.ok ? r : saved().then(s => s ?? r)), () => saved().then(s => s ?? Response.error()));
    return e.respondWith(Promise.race([fresh, slow.then(s => s ?? fresh)]));
  }

  const ocr = url.pathname.includes('/ocr/');
  e.respondWith(
    caches.open(ocr ? OCR : APP).then(async cache => {
      const hit = await cache.match(e.request, { ignoreSearch: true, ignoreVary: true });
      if (hit) return hit;
      const r = await fetch(e.request);
      if (ocr && r.ok && r.status === 200) cache.put(e.request, r.clone()).catch(() => {});
      return r;
    }),
  );
});
