import { expect, test } from '@playwright/test';
import { billFor, email, harness, open, useBase } from './data.harness';

test.beforeEach(({ baseURL }) => useBase(baseURL!));

test('a change shows in another open browser within 5 seconds', async ({ browser }) => {
  const [tej, asha] = [await open(browser, 'Tej'), await open(browser, 'Asha')];
  // Tej finds Asha by her email, then they share a group.
  const hash = await tej.page.evaluate(async e => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(e)))].map(b => b.toString(16).padStart(2, '0')).join(''), asha.email);
  const match = await tej.page.evaluate(h => split.actions.matchContacts([h]), hash);
  expect(match[0].person.id).toBe(asha.id);
  await tej.page.evaluate(id => split.actions.addFriend({ id }), asha.id);
  const took: number[] = [];
  let owed = 0;
  for (const total of [100000, 25001, 300]) {
    const bill = billFor('Dinner ' + total, total, tej.id, [tej.id, asha.id]);
    await tej.page.evaluate(b => split.actions.saveBill({ bill: b }), bill);
    const at = Date.now();
    owed += bill.shares[asha.id];
    // In the list, and in the balance on Home.
    const seen = () => asha.page.evaluate(t => ({ listed: split.view.pages.items.some((b: { title: string }) => b.title === t), owed: split.view.snapshot.balances[0]?.amount ?? 0 }), bill.title);
    await expect.poll(seen, { intervals: [100] }).toEqual({ listed: true, owed });
    took.push(Date.now() - at);
    await expect.poll(() => tej.page.evaluate(() => split.view.snapshot.balances[0]?.amount)).toBe(owed);
  }
  console.log('shown in the other browser after ms:', took.join(', '));
  expect(Math.max(...took)).toBeLessThan(5000);
});

test('polling rests when hidden or untouched, never overlaps, and backs off on errors', async ({ browser }) => {
  const { page, context } = await open(browser, 'Tej');
  const calls: number[] = [];
  let running = 0;
  let most = 0;
  let broken = false;
  await context.route('**/api/changes?*', async r => {
    calls.push(Date.now());
    most = Math.max(most, ++running);
    if (broken) await r.abort();
    else { await new Promise(d => setTimeout(d, 500)); await r.fallback(); }
    running--;
  });
  await page.waitForTimeout(9000);
  expect(calls.length).toBeGreaterThanOrEqual(2);
  expect(calls.length).toBeLessThanOrEqual(4);
  await page.evaluate(() => { for (let i = 0; i < 20; i++) dispatchEvent(new Event('focus')); });
  await page.waitForTimeout(1500);
  expect(most).toBe(1);

  // Hidden: no calls at all. Back: one at once.
  const hide = (v: string) => page.evaluate(s => { Object.defineProperty(document, 'visibilityState', { value: s, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, v);
  await hide('hidden');
  await page.waitForTimeout(1000);
  let before = calls.length;
  await page.waitForTimeout(6000);
  expect(calls.length - before).toBeLessThanOrEqual(1);
  before = calls.length;
  await hide('visible');
  await expect.poll(() => calls.length, { timeout: 1500 }).toBeGreaterThan(before);

  broken = true;
  before = calls.length;
  await page.waitForTimeout(14_000);
  expect(calls.length - before).toBeLessThanOrEqual(3);
  expect(await page.evaluate(() => split.view.sync)).toMatchObject({ online: false, stale: true });
  broken = false;
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await expect.poll(() => page.evaluate(() => split.view.sync)).toMatchObject({ online: true, stale: false });
});

test('a lost answer is retried with the same change ID, and saved once', async ({ browser }) => {
  const { page, context } = await open(browser, 'Tej');
  const ids: string[] = [];
  await context.route('**/api/groups', async r => {
    ids.push(r.request().postDataJSON().changeId);
    // The server saves the first one, but the phone never hears it.
    if (ids.length === 1) { await r.fetch(); await r.abort(); } else await r.fallback();
  });
  const { person } = await page.evaluate(() => split.actions.addPerson({ name: 'Ravi' }));
  const input = { name: 'Goa', type: 'travel', memberIds: [person.id] };
  expect(await page.evaluate(i => split.save.run(i), input)).toBeUndefined();
  expect(await page.evaluate(() => { const { code, message } = split.view.save.error; return { code, message }; })).toMatchObject({ code: 'unsure', message: expect.stringContaining('not sure it saved') });
  const done = await page.evaluate(() => split.save.retry());
  expect(done?.group.name, await page.evaluate(() => split.view.save.error?.message)).toBe('Goa');
  expect(new Set(ids).size).toBe(1);
  await expect.poll(() => page.evaluate(() => split.view.snapshot.groups.length)).toBe(1);

  // Changed after a lost answer: the record ID stays, so there is still only one, and the person is told.
  ids.length = 0;
  await page.evaluate(i => split.save.run(i), { ...input, name: 'Home' });
  const second = await page.evaluate(i => split.save.run(i), { ...input, name: 'My home' });
  expect(new Set(ids).size).toBe(2);
  expect(second).toBeUndefined();
  await expect.poll(() => page.evaluate(() => split.view.snapshot.groups.map((g: { name: string }) => g.name).sort())).toEqual(['Goa', 'Home']);
});

test('signing out clears the phone, and the next person sees nothing of the last one', async ({ browser }) => {
  const tej = await open(browser, 'Tej');
  await tej.page.evaluate(() => split.actions.addPerson({ name: 'Ravi Secret' }));
  await tej.page.evaluate(() => split.draft.setDraft({ use: 'bill', image: new Blob(['x']), facts: { amount: 1, date: null, payee: null, ref: null } }));
  const dump = () => tej.page.evaluate(async () => JSON.stringify(await Promise.all(['kv', 'cache', 'images', 'outbox'].map(s => split.idb.all(s)))));
  await expect.poll(dump).toContain('Ravi Secret');
  await tej.page.evaluate(() => split.google.signOut());
  expect(await tej.page.evaluate(() => [split.view.session.state, split.view.snapshot, split.view.draft])).toEqual(['out', undefined, null]);
  expect(await dump()).not.toContain('Ravi Secret');
  expect(await dump()).not.toContain(tej.email);
  expect((await tej.context.request.get('/api/snapshot')).status()).toBe(401);
});

test('a session ended elsewhere signs this phone out', async ({ browser }) => {
  const { page, context } = await open(browser, 'Tej');
  await context.clearCookies();
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await expect.poll(() => page.evaluate(() => split.view.session)).toEqual({ state: 'out', message: 'Please sign in again' });
  expect(await page.evaluate(() => split.idb.keys('cache'))).toEqual([]);
});

test('someone who is not approved yet waits, also after a reload', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await harness(context);
  expect(await page.evaluate(() => split.view.session.state)).toBe('out');
  await page.evaluate(e => split.google.testSignIn(e, 'New'), email('new'));
  await expect.poll(() => page.evaluate(() => split.view.session)).toMatchObject({ state: 'waiting', message: expect.stringContaining('approve') });
  await page.reload();
  await expect.poll(() => page.evaluate(() => globalThis.split?.view.session?.state)).toBe('waiting');
});

test('works in a window that cannot store anything', async ({ browser }) => {
  const tej = await open(browser, 'Tej');
  await tej.context.addInitScript(() => { Object.defineProperty(globalThis, 'indexedDB', { get() { throw new Error('blocked'); } }); });
  await tej.page.reload();
  await expect.poll(() => tej.page.evaluate(() => globalThis.split?.view.session?.state)).toMatch(/in|setup/);
  await tej.page.evaluate(() => split.actions.addPerson({ name: 'Ravi' }));
  await expect.poll(() => tej.page.evaluate(() => split.view.snapshot.people.length)).toBe(1);
  expect(await tej.page.evaluate(() => split.view.sync.keeps)).toBe(false);
});

test('app lock: wrong tries wait longer, survive a reload, and the tenth signs out', async ({ browser }) => {
  const { page } = await open(browser, 'Tej');
  await page.evaluate(() => split.lock.setPin('2580'));
  expect(await page.evaluate(() => split.lock.tryPin('2580'))).toEqual({ ok: true });
  for (let i = 1; i <= 4; i++) expect(await page.evaluate(() => split.lock.tryPin('0000'))).toMatchObject({ ok: false, triesLeft: 10 - i });
  const { until } = await page.evaluate(() => split.lock.tryPin('2580'));
  expect(until).toBeGreaterThan(Date.now());
  await page.reload();
  await page.waitForFunction(() => globalThis.split);
  expect(await page.evaluate(() => split.lock.tryPin('2580'))).toMatchObject({ ok: false, triesLeft: 6, until });
  // Skip the waiting, as if it had passed.
  const later = () => page.evaluate(async () => split.idb.put('kv', 'lock', { ...(await split.idb.get('kv', 'lock')), until: 0 }));
  for (let i = 5; i < 10; i++) { await later(); expect(await page.evaluate(() => split.lock.tryPin('0000'))).toMatchObject({ ok: false, triesLeft: 10 - i }); }
  await later();
  expect(await page.evaluate(() => split.lock.tryPin('0000'))).toMatchObject({ signedOut: true });
  await expect.poll(() => page.evaluate(() => split.view.session.state)).toBe('out');
});
