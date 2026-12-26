import { expect, test } from '@playwright/test';
import { billFor, harness, open, useBase } from './data.harness';

test.beforeEach(({ baseURL }) => useBase(baseURL!));

const titles = (page: import('@playwright/test').Page): Promise<string[]> => page.evaluate(() => split.view.pages.items.map((b: { title: string }) => b.title));
const add = async (page: import('@playwright/test').Page) => (await page.evaluate(() => split.actions.addPerson({ name: 'Ravi' }))).person.id as string;
/** A tiny real image, drawn in the page. */
const PICTURE = `(async () => { const c = document.createElement('canvas'); c.width = c.height = 60; const g = c.getContext('2d'); g.fillStyle = 'teal'; g.fillRect(0, 0, 60, 60); return new Promise(d => c.toBlob(d, 'image/png')); })()`;

test('offline: read saved data, add bills, and they are sent in order when back', async ({ browser }) => {
  const tej = await open(browser, 'Tej');
  const ravi = await add(tej.page);
  await tej.page.evaluate(b => split.actions.saveBill({ bill: b }), billFor('Online', 1000, tej.id, [tej.id, ravi]));
  await expect.poll(() => titles(tej.page)).toEqual(['Online']);
  // Loaded once, so its answer is on the phone.
  const [sent, order]: [string[], string[]] = [[], []];
  await tej.context.route('**/api/{bills,receipts}', async r => {
    if (r.request().method() === 'POST') { order.push(new URL(r.request().url()).pathname); if (r.request().url().endsWith('/bills')) sent.push(r.request().postDataJSON().bill.title); }
    await r.fallback();
  });

  await tej.context.setOffline(true);
  for (const [i, title] of ['First', 'Second'].entries()) {
    const out = await tej.page.evaluate(async ([b, picture]) => split.actions.saveBill({ bill: b, image: picture ? await (0, eval)(picture as string) : undefined }), [billFor(title, 2000 + i, tej.id, [tej.id, ravi]), i ? '' : PICTURE] as const);
    expect(out).toMatchObject({ queued: true });
  }
  expect(await tej.page.evaluate(() => split.view.sync)).toMatchObject({ online: false, saving: 2, failed: 0 });
  expect(await tej.page.evaluate(() => split.view.list.map((b: any) => [b.title, b.waiting ?? null]))).toEqual(expect.arrayContaining([['First', 'waiting'], ['Second', 'waiting'], ['Online', null]]));
  // Not in balances, and nothing else may be changed offline.
  expect(await tej.page.evaluate(() => split.view.snapshot.balances[0].amount)).toBe(500);
  expect(await tej.page.evaluate(() => split.actions.createGroup({ name: 'x', type: 'other', memberIds: [] }).catch((e: any) => ({ code: e.code, message: e.message })))).toEqual({ code: 'offline', message: expect.stringContaining('You are offline') });

  await tej.context.setOffline(false);
  await expect.poll(() => titles(tej.page)).toEqual(expect.arrayContaining(['First', 'Second', 'Online']));
  expect(sent).toEqual(['First', 'Second']);
  expect(order).toEqual(['/api/receipts', '/api/bills', '/api/bills']);
  expect(await tej.page.evaluate(() => split.view.outbox.items)).toEqual([]);
  const first = await tej.page.evaluate(() => split.view.pages.items.find((b: { title: string }) => b.title === 'First'));
  expect((await tej.context.request.get('/api/receipts/' + first.receiptId)).headers()['content-type']).toBe('image/png');
});

test('offline: the app opens with the last saved data after a restart', async ({ browser }) => {
  const tej = await open(browser, 'Tej');
  const ravi = await add(tej.page);
  await tej.page.evaluate(b => split.actions.saveBill({ bill: b }), billFor('Lunch', 1000, tej.id, [tej.id, ravi]));
  await expect.poll(() => titles(tej.page)).toEqual(['Lunch']);
  await tej.page.waitForTimeout(500);
  // The page itself comes from the harness, only the server is gone.
  await tej.context.route('**/api/**', r => r.abort());
  await tej.page.reload();
  await expect.poll(() => tej.page.evaluate(() => globalThis.split?.view.session?.state)).toMatch(/in|setup/);
  await expect.poll(() => titles(tej.page)).toEqual(['Lunch']);
  expect(await tej.page.evaluate(() => split.view.sync)).toMatchObject({ online: false, stale: true });
});

test('two open tabs never send a bill twice', async ({ browser }) => {
  const tej = await open(browser, 'Tej');
  const ravi = await add(tej.page);
  const other = await harness(tej.context);
  let posts = 0;
  await tej.context.route('**/api/bills', async r => { if (r.request().method() === 'POST') { posts++; await new Promise(d => setTimeout(d, 400)); } await r.fallback(); });
  await tej.context.setOffline(true);
  for (const t of ['A', 'B', 'C']) await tej.page.evaluate(b => split.actions.saveBill({ bill: b }), billFor(t, 900, tej.id, [tej.id, ravi]));
  await expect.poll(() => other.evaluate(() => split.view.outbox.items.length)).toBe(3);
  await tej.context.setOffline(false);
  await expect.poll(() => titles(other).then(t => t.length), { timeout: 20_000 }).toBe(3);
  await tej.page.waitForTimeout(1500);
  expect(posts).toBe(3);
  expect(await titles(tej.page)).toHaveLength(3);
});

test('an answer lost while sending a new bill still saves it exactly once', async ({ browser }) => {
  const tej = await open(browser, 'Tej');
  const ravi = await add(tej.page);
  let lost = false;
  await tej.context.route('**/api/bills', async r => {
    if (r.request().method() === 'POST' && !lost) { lost = true; await r.fetch(); return r.abort(); }
    return r.fallback();
  });
  expect(await tej.page.evaluate(b => split.actions.saveBill({ bill: b }), billFor('Taxi', 5000, tej.id, [tej.id, ravi]))).toMatchObject({ queued: true });
  await expect.poll(() => tej.page.evaluate(() => split.view.outbox.items.length), { timeout: 20_000 }).toBe(0);
  await expect.poll(() => titles(tej.page)).toEqual(['Taxi']);
  await expect.poll(() => tej.page.evaluate(() => split.view.snapshot.balances[0]?.amount)).toBe(2500);
});

test('a refused bill stays with its reason, and can be fixed or deleted', async ({ browser }) => {
  const tej = await open(browser, 'Tej');
  const ravi = await add(tej.page);
  const { group } = await tej.page.evaluate(m => split.actions.createGroup({ name: 'Goa', type: 'travel', memberIds: [m] }), ravi);
  await tej.context.setOffline(true);
  const inGroup = (t: string) => billFor(t, 1000, tej.id, [tej.id, ravi], group.id);
  for (const t of ['One', 'Two']) await tej.page.evaluate(b => split.actions.saveBill({ bill: b }), inGroup(t));
  await tej.page.evaluate(b => split.actions.saveBill({ bill: b }), billFor('Direct', 1000, tej.id, [tej.id, ravi]));
  // Meanwhile the group is deleted from another phone.
  const gone = await tej.context.request.post(`/api/groups/${group.id}/delete`, { headers: { origin: test.info().project.use.baseURL! }, data: { changeId: crypto.randomUUID() } });
  expect(gone.status(), await gone.text()).toBe(200);
  await tej.context.setOffline(false);
  await expect.poll(() => tej.page.evaluate(() => split.view.sync.failed)).toBe(2);
  // One refused bill does not hold up the others.
  await expect.poll(() => titles(tej.page)).toEqual(['Direct']);
  const items = await tej.page.evaluate(() => split.view.outbox.items);
  expect(items[0]).toMatchObject({ state: 'refused', error: { message: expect.stringMatching(/deleted|not found/i) } });
  await tej.page.evaluate(([id, b]) => split.view.outbox.fix(id, b), [items[0].id, billFor('One', 1000, tej.id, [tej.id, ravi])] as const);
  await expect.poll(() => titles(tej.page)).toEqual(expect.arrayContaining(['Direct', 'One']));
  await tej.page.evaluate(id => split.view.outbox.remove(id), items[1].id);
  expect(await tej.page.evaluate(() => split.view.outbox.items)).toEqual([]);
});

test('signing out warns before unsent bills are lost, and another person never sends them', async ({ browser }) => {
  const tej = await open(browser, 'Tej');
  const asha = await open(browser, 'Asha');
  const ravi = await add(tej.page);
  await tej.context.setOffline(true);
  await tej.page.evaluate(b => split.actions.saveBill({ bill: b }), billFor('Mine', 1000, tej.id, [tej.id, ravi]));
  const warned = (run: string) => tej.page.evaluate(r => (0, eval)(r).then(() => null, (e: any) => ({ field: e.field, message: e.message })), run);
  expect(await warned('split.google.signOut()')).toEqual({ field: 'unsent', message: expect.stringContaining('1 bill on this phone has not been sent') });

  // The session ends elsewhere. The bill waits for Tej, and Asha is warned when she signs in here.
  await tej.context.clearCookies();
  await tej.context.route('**/api/bills', r => (r.request().method() === 'POST' ? r.abort() : r.fallback()));
  await tej.context.setOffline(false);
  await expect.poll(() => tej.page.evaluate(() => split.view.session.state)).toBe('out');
  expect(await warned(`split.google.testSignIn('${asha.email}', 'Asha')`)).toMatchObject({ field: 'unsent' });
  await tej.context.unroute('**/api/bills');
  await tej.page.evaluate(e => split.google.testSignIn(e, 'Tej'), tej.email);
  await expect.poll(() => titles(tej.page)).toEqual(['Mine']);

  // With nothing waiting, Asha gets in, and nothing of Tej is left.
  await tej.page.evaluate(() => split.google.signOut());
  await tej.page.evaluate(e => split.google.testSignIn(e, 'Asha'), asha.email);
  await expect.poll(() => tej.page.evaluate(() => split.view.snapshot?.me.email)).toBe(asha.email);
  expect(await tej.page.evaluate(async () => JSON.stringify(await split.idb.all('cache')))).not.toContain('Mine');
});
