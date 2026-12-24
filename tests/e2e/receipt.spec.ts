import { existsSync, readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { harness } from './data.harness';

/** Reading receipts in a real browser, with the real reader files from /ocr/. */
const read = async (page: Page, data: string) => page.evaluate(async src => {
  const file = await (await fetch(src)).blob();
  const at = performance.now();
  const [facts, small] = [await split.reader.readReceipt(file), await split.reader.shrink(file)];
  return { ...facts, ms: Math.round(performance.now() - at), size: small.size, type: small.type };
}, data);

const SAMPLES = {
  gpay: { amount: 240000, date: '2026-10-24', ref: '629712345678', payee: { name: 'Toit Brewpub', direction: 'sent' } },
  gpaydark: { amount: 7500, date: '2026-12-09', ref: '634411223344', payee: { name: 'Asha Shah', direction: 'sent' } },
  phonepe: { amount: 45000, date: '2026-12-02', ref: '633698765432', payee: { name: 'Ravi Kumar', direction: 'sent' } },
  paytm: { amount: 125050, date: '2026-11-05', ref: '631245678901', payee: { name: 'Sri Balaji Stores', direction: 'sent' } },
  received: { amount: 1200000, date: '2026-12-01', ref: '633500112233', payee: { name: 'Meera Iyer', direction: 'received' } },
};

test('sample screenshots from UPI apps are read right, each within 10 seconds', async ({ context }) => {
  test.skip(!existsSync('test-receipts'), 'The sample receipts are private and not in the repository. Put them in test-receipts/ to run this');
  test.setTimeout(120_000);
  const page = await harness(context);
  for (const [name, want] of Object.entries(SAMPLES)) {
    const got = await read(page, 'data:image/png;base64,' + readFileSync(`test-receipts/${name}.png`, 'base64'));
    console.log(name, got.amount, got.date, got.ref, got.payee?.name, 'sure', got.sure, got.ms + ' ms', Math.round(got.size / 1000) + ' kB');
    expect.soft(got, name).toMatchObject({ ...want, unfinished: false });
    expect.soft(got.ms, name).toBeLessThan(10_000);
    expect.soft(got.size, name).toBeLessThanOrEqual(220_000);
  }
});

/** A made-up receipt, drawn in the page, so this check always runs. */
const draw = (page: Page, o: { dark?: boolean; status: string; noise?: boolean }) => page.evaluate(({ dark, status, noise }) => {
  const c = document.createElement('canvas');
  c.width = 1080; c.height = noise ? 2400 : 1500;
  const g = c.getContext('2d')!;
  g.fillStyle = dark ? '#1f1f1f' : '#fff';
  g.fillRect(0, 0, c.width, c.height);
  // Like a photo: every pixel a little different, so it is large.
  if (noise) { const d = g.getImageData(0, 1400, 1080, 1000); for (let i = 0; i < d.data.length; i++) if (i % 4 < 3) d.data[i] = Math.random() * 255; g.putImageData(d, 0, 1400); }
  g.fillStyle = dark ? '#eee' : '#222';
  const line = (t: string, y: number, size: number, x = 90) => { g.font = `${size}px "Segoe UI", Roboto, "Noto Sans", sans-serif`; g.fillText(t, x, y); };
  line('To Corner Cafe', 190, 48, 340);
  line('₹3,605', 460, 130, 330);
  line(status, 680, 40, 440);
  line('14 Nov 2026, 7:45 pm', 750, 36, 370);
  line('UPI transaction ID', 980, 34);
  line('631812345670', 1035, 36);
  return c.toDataURL('image/png');
}, o);

test('a drawn receipt is read, light and dark, and a failed payment is noticed', async ({ context }) => {
  test.setTimeout(90_000);
  const page = await harness(context);
  const want = { amount: 360500, date: '2026-11-14', ref: '631812345670', payee: { name: 'Corner Cafe', direction: 'sent' } };
  expect(await read(page, await draw(page, { status: 'Completed' }))).toMatchObject({ ...want, unfinished: false });
  expect(await read(page, await draw(page, { status: 'Failed', dark: true }))).toMatchObject({ ...want, unfinished: true });
});

test('large pictures become small, and lose hidden details', async ({ context }) => {
  const page = await harness(context);
  const got = await page.evaluate(async src => {
    const png = await (await fetch(src)).blob();
    // Put a place into the picture the way cameras do (an EXIF block), then make the copy.
    const jpeg = new Uint8Array(await (await createImageBitmap(png).then(b => { const c = new OffscreenCanvas(b.width, b.height); c.getContext('2d')!.drawImage(b, 0, 0); return c.convertToBlob({ type: 'image/jpeg', quality: 0.95 }); })).arrayBuffer());
    const secret = new TextEncoder().encode('Exif\0\0GPS 12.9716 77.5946');
    const file = new Blob([jpeg.slice(0, 2), new Uint8Array([0xff, 0xe1, 0, secret.length + 2]), secret, jpeg.slice(2)], { type: 'image/jpeg' });
    const small: Blob = await split.reader.shrink(file);
    return { before: file.size, had: (await file.text()).includes('GPS 12.97'), size: small.size, type: small.type, has: /GPS|Exif/.test(await small.text()) };
  }, await draw(page, { status: 'Completed', noise: true }));
  expect(got.before).toBeGreaterThan(400_000);
  expect(got).toMatchObject({ had: true, has: false, type: 'image/jpeg' });
  expect(got.size).toBeLessThanOrEqual(220_000);
});

/* ---------- the screen itself, in the built app ---------- */

/** Signed in as the owner, past the first steps. */
async function enter(context: BrowserContext, base: string) {
  const headers = { origin: new URL(base).origin };
  expect((await context.request.post('/api/session', { headers, data: { test: { email: 'owner@example.com', name: 'Owner' }, device: 'test' } })).status()).toBe(200);
  expect((await context.request.patch('/api/me', { headers, data: { changeId: crypto.randomUUID(), setupDone: true } })).status()).toBe(200);
}
/** A page of our address with no app in it, to draw the receipt. */
async function picture(context: BrowserContext, o: Parameters<typeof draw>[1]) {
  const p = await context.newPage();
  await p.goto('/manifest.webmanifest');
  const url = await draw(p, o);
  await p.close();
  return Buffer.from(url.split(',')[1], 'base64');
}
const draft = (page: Page) => page.evaluate(() => new Promise<any>((done, fail) => {
  const r = indexedDB.open('split', 1);
  r.onerror = fail;
  r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').get('draft'); g.onsuccess = () => { r.result.close(); const d = g.result; done(d && { ...d, image: d.image?.size }); }; };
}));

test('choose a picture, correct it, and go on to a new bill', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  // The same protections the published app has, so a blocked file shows up here.
  const rules: { source: string; headers: { key: string; value: string }[] }[] = JSON.parse(readFileSync('vercel.json', 'utf8')).headers;
  await context.route(u => !u.pathname.startsWith('/api/'), async r => {
    const got = await r.fetch();
    const path = new URL(r.request().url()).pathname;
    const add = Object.fromEntries(rules.filter(x => new RegExp(`^${x.source}$`).test(path)).flatMap(x => x.headers).map(h => [h.key.toLowerCase(), h.value.replace('; upgrade-insecure-requests', '')]));
    await r.fulfill({ response: got, headers: { ...got.headers(), ...add } });
  });
  await enter(context, baseURL!);
  const file = await picture(context, { status: 'Failed' });
  const page = await context.newPage();
  const blocked: string[] = [];
  page.on('console', m => { if (/Content Security Policy|Refused to/i.test(m.text())) blocked.push(m.text()); });
  await page.goto('/#/receipt');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'r.png', mimeType: 'image/png', buffer: file });
  await expect(page.getByLabel('Amount in rupees')).toHaveValue('3,605', { timeout: 25_000 });
  await expect(page.getByText('This payment may not have gone through')).toBeVisible();
  await expect(page.getByText('Nothing is saved yet')).toBeVisible();
  await expect(page.getByLabel('Paid to')).toHaveValue('Corner Cafe');
  await expect(page.getByText('14 Nov 2026')).toBeVisible();
  const ref = page.getByLabel('UPI reference (optional)');
  await expect(ref).toHaveValue('631812345670');
  await ref.fill('123');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('A UPI reference has 12 digits')).toBeVisible();
  await ref.fill('631812345671');
  // Typed as a person does. fill() is too early for this field: it drops its commas when it gets the cursor.
  await page.getByLabel('Amount in rupees').click();
  await page.waitForTimeout(100);
  await page.keyboard.type('3600');
  await expect(page.getByLabel('Amount in rupees')).toHaveValue('3600');
  await page.getByLabel('Paid to').fill('Corner Café');
  await page.getByRole('radio', { name: /A new bill/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/#\/add\?receipt=1/);
  await page.reload();
  expect(await draft(page)).toMatchObject({ use: 'bill', image: expect.any(Number), facts: { amount: 360000, date: '2026-11-14', ref: '631812345671', payee: { name: 'Corner Café' } } });
  expect(blocked).toEqual([]);
});

test('a file that cannot be read keeps the person going', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await enter(context, baseURL!);
  const file = await picture(context, { status: 'Completed' });
  await context.route('**/ocr/**', r => r.abort());
  const page = await context.newPage();
  await page.goto('/#/receipt?use=repayment');
  const input = page.locator('input[type=file]').first();
  await input.setInputFiles({ name: 'r.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') });
  await expect(page.getByText('could not be opened as an image')).toBeVisible();
  await input.setInputFiles({ name: 'r.png', mimeType: 'image/png', buffer: file });
  // Reading fails: the image is kept and the details can be typed.
  await expect(page.getByText('We could not read this one')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('button', { name: 'Enlarge receipt' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Enter the amount')).toBeVisible();
  await page.getByLabel('Amount in rupees').fill('75.50');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/#\/settle\?receipt=1/);
  expect(await draft(page)).toMatchObject({ use: 'repayment', image: expect.any(Number), facts: { amount: 7550 } });
});

test('Share from another app: waits for sign-in, survives a reload, and is cleared when used', async ({ browser, baseURL }) => {
  const context = await browser.newContext();
  const file = (await picture(context, { status: 'Completed' })).toString('base64');
  const page = await context.newPage();
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const share = (files: { data: string; type: string; name: string }[], text = '') => page.evaluate(async ([list, words]) => {
    const f = document.createElement('form');
    f.method = 'post'; f.enctype = 'multipart/form-data'; f.action = '/share-target';
    const t = new DataTransfer();
    for (const x of list) t.items.add(new File([await (await fetch(`data:${x.type};base64,${x.data}`)).arrayBuffer()], x.name, { type: x.type }));
    const i = Object.assign(document.createElement('input'), { type: 'file', name: 'receipt', multiple: true, files: t.files });
    const w = Object.assign(document.createElement('input'), { name: 'text', value: words });
    f.append(i, w);
    document.body.append(f);
    f.submit();
  }, [files, text] as const);

  await share([{ data: btoa('%PDF'), type: 'application/pdf', name: 'a.pdf' }, { data: file, type: 'image/png', name: 'r.png' }, { data: file, type: 'image/png', name: 'r2.png' }]);
  await page.waitForURL(/#\/(receipt|start|$)/);
  await expect(page.getByLabel('Amount in rupees')).toHaveCount(0);
  await enter(context, baseURL!);
  await page.goto('about:blank');
  await page.goto('/#/receipt?shared=1');
  const amount = page.getByLabel('Amount in rupees');
  await expect(amount).toHaveValue('3,605', { timeout: 25_000 });
  await expect(page.getByText('Only the first image was read')).toBeVisible();
  await page.reload();
  await expect(amount).toHaveValue('3,605', { timeout: 25_000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/#\/add/);
  await expect.poll(() => page.evaluate(() => caches.has('split-shared'))).toBe(false);

  // Words only.
  await share([], 'You paid ₹250.00 to Ravi on 12 Dec 2026. UPI Ref No 634600001111');
  await expect(amount).toHaveValue('250', { timeout: 15_000 });
  await expect(page.getByText('shared words, not an image')).toBeVisible();

  // A day later it is gone.
  await page.evaluate(async () => { const c = await caches.open('split-shared'); await c.put('/shared-info', new Response(JSON.stringify({ at: Date.now() - 90_000_000, text: 'old', images: 0, others: 0 }))); });
  await page.reload();
  await expect(page.getByText('did not arrive')).toBeVisible();
  expect(await page.evaluate(() => caches.has('split-shared'))).toBe(false);
});

test('the service worker: opens offline, never keeps server answers, and shows alerts', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ permissions: ['notifications'] });
  await enter(context, baseURL!);
  const page = await context.newPage();
  await page.goto('/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForTimeout(1500);
  const kept: string[] = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async k => (await (await caches.open(k)).keys()).map(r => r.url)))).flat());
  expect(kept.length).toBeGreaterThan(10);
  expect(kept.filter(u => u.includes('/api/'))).toEqual([]);

  const cdp = await context.newCDPSession(page);
  const found = new Promise<string>(done => cdp.on('ServiceWorker.workerRegistrationUpdated', e => e.registrations[0] && done(e.registrations[0].registrationId)));
  await cdp.send('ServiceWorker.enable');
  const id = await found;
  const push = (data: string) => cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(baseURL!).origin, registrationId: id, data });
  const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(n => ({ title: n.title, body: n.body, tag: n.tag, link: n.data.link })));
  await push(JSON.stringify({ data: { title: 'Asha added Dinner', body: 'Your share is ₹500', link: '/bill/123', tag: '123' }, from: '1' }));
  await expect.poll(shown).toEqual([{ title: 'Asha added Dinner', body: 'Your share is ₹500', tag: '123', link: '/bill/123' }]);
  await push(JSON.stringify({ data: { title: 'Bad', link: '//evil.example/x', tag: '123' } }));
  await expect.poll(shown).toEqual([{ title: 'Bad', body: 'Something changed. Tap to see it', tag: '123', link: '/activity' }]);
  await context.serviceWorkers()[0].evaluate(async () => {
    const self = globalThis as any;
    const [n] = await self.registration.getNotifications();
    self.dispatchEvent(new self.NotificationEvent('notificationclick', { notification: n }));
  });
  await expect(page).toHaveURL(/#\/activity$/);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 15_000 });
});
