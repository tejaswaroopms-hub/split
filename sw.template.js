// Makes Split work offline and lets other apps share a receipt into it.
// The build fills in the two values below.
const VERSION = '__VERSION__';
const FILES = __FILES__;
const APP = 'split-app-' + VERSION;
// Raise the number when the receipt reader is updated.
const OCR = 'split-ocr-1';
const SHARED = 'split-shared';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});

// A new version waits until the person taps "Update", or until every tab is closed, so nothing half typed is lost.
self.addEventListener('message', e => {
  if (e.data === 'use-now') self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('split-app-') && k !== APP).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Another app shared into Split. The receipt page picks it up from here, after sign-in if needed. It is thrown away after a day. */
async function takeShare(request) {
  try {
    const form = await request.formData();
    // Some apps send several files, or a file under another name. The first image wins.
    const files = [...form.values()].filter(v => typeof v !== 'string' && v.size > 0);
    const images = files.filter(f => f.type.startsWith('image/') || (!f.type && /\.(jpe?g|png|webp|heic)$/i.test(f.name)));
    const text = ['title', 'text', 'url'].map(k => form.get(k)).filter(x => typeof x === 'string' && x).join('\n').slice(0, 5000);
    const cache = await caches.open(SHARED);
    await cache.delete('/shared-image');
    if (images[0]) await cache.put('/shared-image', new Response(images[0], { headers: { 'content-type': images[0].type || 'image/jpeg' } }));
    await cache.put('/shared-info', new Response(JSON.stringify({ at: Date.now(), text, images: images.length, others: files.length - images.length })));
  } catch {
    // Open the receipt page anyway, where the image can be picked by hand.
  }
  return Response.redirect(new URL('/#/receipt?shared=1', location.origin).href, 303);
}

/** Alerts may only open pages of this app. */
const pageOf = link => (typeof link === 'string' && /^\/(?!\/)[\w\-/?=&%.]*$/.test(link) ? link : '/activity');

// The words come ready from our server. Every alert must be shown, or the browser takes the permission away.
self.addEventListener('push', e => {
  let m = {};
  try {
    const all = e.data.json();
    m = { ...all.notification, ...(all.data ?? all) };
  } catch {
    // Show the plain alert below.
  }
  const text = (v, other) => (typeof v === 'string' && v ? v : other);
  e.waitUntil(self.registration.showNotification(text(m.title, 'Split'), {
    body: text(m.body, 'Something changed. Tap to see it'), icon: '/icon-192.png', badge: '/icon-192.png',
    tag: text(m.tag, undefined), renotify: !!text(m.tag, ''), data: { link: pageOf(m.link) },
  }));
});

// Tapping an alert opens what it is about.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const to = new URL('/#' + pageOf(e.notification.data?.link), location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async list => {
    const open = list.find(c => c.focused) ?? list[0];
    if (!open) return self.clients.openWindow(to);
    // A tab this worker does not control yet cannot be moved, so open a new one.
    return open.navigate(to).then(c => (c ?? open).focus(), () => self.clients.openWindow(to));
  }));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Answers from the server are never kept here. The app keeps its own copy, for one account only.
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.method === 'POST' && url.pathname === '/share-target') return e.respondWith(takeShare(e.request));
  if (e.request.method !== 'GET') return;

  // Opening the app: newest version when online, the saved one when offline or slow.
  if (e.request.mode === 'navigate') {
    const saved = () => caches.open(APP).then(c => c.match('/index.html', { ignoreVary: true }));
    const slow = new Promise(done => setTimeout(done, 3000)).then(saved);
    const fresh = fetch(e.request).then(r => (r.ok ? r : saved().then(s => s ?? r)), () => saved().then(s => s ?? Response.error()));
    return e.respondWith(Promise.race([fresh, slow.then(s => s ?? fresh)]));
  }

  const ocr = url.pathname.startsWith('/ocr/');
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
