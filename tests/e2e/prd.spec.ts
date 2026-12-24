import { expect, request, test, type Page } from '@playwright/test';
import { befriend, bill, guest, linkFor, Someone, theOwner, uuid } from './profile.helper';

/** Clauses of the product requirements that no other journey proved, on the real screens. A failing test here is a gap in the app. */

const mine: string[] = [];
async function prd(base: string, name: string, more: object = {}) {
  const address = `prd-${name.toLowerCase()}-${Date.now().toString(36)}-${process.pid}-${mine.length}@example.com`;
  mine.push(address);
  await (await theOwner(base)).send('post', '/access', { email: address, status: 'allowed' });
  const p = new Someone(await request.newContext(), base, name, address);
  p.id = (await p.send('post', '/session', { test: { email: address, name }, device: 'Chrome on Android' })).me.personId;
  await p.send('patch', '/me', { setupDone: true, ...more });
  return p;
}
test.afterAll(async ({ baseURL }) => { if (mine.length) { const o = await theOwner(baseURL!); for (const e of mine.splice(0)) await o.send('post', '/access', { email: e, status: 'refused' }); } });

const top = (page: Page) => page.locator('main:not([inert])');
async function show(page: Page, path: string) {
  await page.evaluate(x => { location.hash = x; }, path);
  await page.waitForTimeout(400);
  await expect(page.locator('.sk')).toHaveCount(0, { timeout: 15_000 });
  await expect(top(page).locator('h1')).toBeVisible();
  await page.waitForTimeout(300);
}
/** What breaks a rule on the screen as it is now. An open sheet counts as its own view. */
const problems = (page: Page) => page.evaluate(() => {
  const root = document.querySelector('.shell')!;
  const live = (e: Element) => !e.closest('[inert]') && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const name = (e: Element) => `${e.getAttribute('class')} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').slice(0, 40)}"`;
  const all = [...root.querySelectorAll('*')].filter(live);
  // A link inside a sentence is the one exception WCAG allows.
  const small = all.filter(e => e.matches('button:not(.in), a[href]:not(.in), [role=radio], [role=tab], label.li')).filter(e => { const r = e.getBoundingClientRect(); return r.width < 47.9 || r.height < 47.9; }).map(e => 'under 48 px: ' + name(e));
  const tiny = all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(e).fontSize) < 12).map(e => 'under 12 px: ' + name(e));
  const shadow = all.filter(e => getComputedStyle(e).boxShadow !== 'none').map(e => 'shadow: ' + name(e));
  const view = document.querySelector('[role=dialog]') ?? root;
  const filled = [...view.querySelectorAll('.btn.b1, .btn.b5, .fabx, .track')].filter(live).map(name);
  const wide = [...document.querySelectorAll('main:not([inert])')].some(m => m.scrollWidth > m.clientWidth) ? ['scrolls sideways'] : [];
  return [...new Set([...small, ...tiny, ...shadow, ...wide, ...(filled.length > 1 ? ['more than one main button: ' + filled.join(' + ')] : [])])];
});

async function life(base: string) {
  const [tej, asha] = [await prd(base, 'Tej', { upi: 'tej@okaxis' }), await prd(base, 'Asha', { upi: 'asha@okaxis' })];
  await befriend(tej, asha);
  const ravi = await guest(tej, 'Ravi');
  const goa = uuid();
  await tej.send('post', '/groups', { id: goa, name: 'Goa', type: 'travel', memberIds: [asha.id, ravi] });
  const dinner = await bill(tej, { title: 'Dinner', total: 100001, people: [tej.id, asha.id, ravi], groupId: goa });
  const cab = await bill(asha, { title: 'Cab', total: 60000, people: [tej.id, asha.id] });
  await bill(asha, { title: 'Hotel', total: 90000, people: [tej.id, asha.id, ravi], groupId: goa });
  return { tej, asha, ravi, goa, dinner, cab };
}

test('Look: 48 px to touch, 12 px to read, one main button, no shadows, on every screen at 320 px', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const { tej, asha, ravi, goa, dinner, cab } = await life(baseURL!);
  const pay = uuid();
  await tej.send('post', '/payments', { id: pay, payment: { from: tej.id, to: asha.id, amount: 1000, method: 'upi', date: '2026-12-02', allocations: [{ scope: 'direct', amount: 1000 }] } });
  const link = await linkFor(tej, dinner.id, ravi);
  const { page, context } = await tej.open(browser, '/', { viewport: { width: 320, height: 700 }, reducedMotion: 'reduce' });
  const bad: string[] = [];
  const look = async (where: string) => { for (const p of await problems(page)) bad.push(`${where}: ${p}`); };
  for (const p of [
    '/', '/splits', '/splits?tab=people', '/insights', '/activity', '/profile', '/new-group', '/add', `/add?group=${goa}`, '/receipt', '/settle', '/contacts', '/security', '/alerts', '/privacy',
    `/group/${goa}`, `/group/${goa}?tab=members`, `/group/${goa}?tab=spending`, `/group/${goa}?tab=payments`, `/group/${goa}/simplify`, `/group/${goa}/edit`, `/person/${asha.id}`, `/person/${ravi}`,
    `/bill/${dinner.id}`, `/bill/${dinner.id}?tab=talk`, `/bill/${dinner.id}?tab=history`, `/bill/${cab.id}`, `/bill/${dinner.id}/edit`, `/settle?person=${asha.id}`, `/payment/${pay}`, link,
  ]) { await show(page, p); await look(p.replace(/[\w-]{32,36}/g, 'ID')); }
  const sheets: [string, string, string][] = [
    ['/splits?tab=people', 'Add friend', 'Add a friend'], [`/group/${goa}`, 'More', 'Goa'], [`/bill/${cab.id}`, 'Dispute', 'Dispute this bill'], [`/payment/${pay}`, 'Cancel payment', 'Cancel this payment?'], ['/profile', 'Edit details', 'Your details'], ['/profile', 'Delete account', 'Delete your account'],
  ];
  for (const [path, button, title] of sheets) {
    await show(page, path);
    await top(page).getByRole('button', { name: button, exact: true }).first().click();
    await expect(page.getByRole('dialog', { name: title })).toBeVisible();
    await page.waitForTimeout(500);
    await look(`${path.replace(/[\w-]{32,36}/g, 'ID')} > ${title}`);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await context.close();
  expect(bad).toEqual([]);
});

test('Screens: every empty list offers the next step', async ({ browser, baseURL }) => {
  const [tej, meera] = [await prd(baseURL!, 'Tej'), await prd(baseURL!, 'Meera')];
  await befriend(tej, meera);
  const flat = uuid();
  await tej.send('post', '/groups', { id: flat, name: 'Flat', type: 'home', memberIds: [meera.id] });
  const { page, context } = await tej.open(browser);
  const dead: string[] = [];
  const look = async (where: string) => dead.push(...(await top(page).locator('.empty').filter({ hasNot: page.locator('button, a') }).locator('h2').allTextContents()).map(t => `${where}: ${t}`));
  for (const [where, path] of [['Insights', '/insights'], ['group bills', `/group/${flat}`], ['group spending', `/group/${flat}?tab=spending`], ['group payments', `/group/${flat}?tab=payments`], ['person bills', `/person/${meera.id}`], ['person payments', `/person/${meera.id}?tab=payments`]]) { await show(page, path); await look(where); }
  await show(page, '/activity');
  for (const f of ['Payments', 'Edits']) { await page.getByRole('radio', { name: f }).click(); await expect(page.locator('.sk')).toHaveCount(0); await page.waitForTimeout(300); await look('Activity ' + f); }
  await context.close();
  expect(dead).toEqual([]);
});

test('Motion: with reduced motion a new page does not slide, and without it it does', async ({ browser, baseURL }) => {
  const tej = await prd(baseURL!, 'Tej');
  for (const reducedMotion of ['reduce', 'no-preference'] as const) {
    const { page, context } = await tej.open(browser, '/', { reducedMotion });
    await show(page, '/security');
    await show(page, '/');
    const places = await page.evaluate(async () => {
      const seen = new Set<number>();
      location.hash = '/security';
      for (const end = performance.now() + 600; performance.now() < end;) {
        await new Promise(requestAnimationFrame);
        for (const m of document.querySelectorAll('main')) seen.add(Math.round(new DOMMatrix(getComputedStyle(m).transform).m41));
      }
      return [...seen];
    });
    // A page may start at the side for one frame, but it must not travel.
    const between = places.filter(x => x !== 0 && Math.abs(x) !== 390);
    if (reducedMotion === 'reduce') expect(between).toEqual([]);
    else expect(between.length).toBeGreaterThan(3);
    await context.close();
  }
});

test('P1: Automatic follows the phone while the app is open', async ({ browser, baseURL }) => {
  const tej = await prd(baseURL!, 'Tej');
  const { page, context } = await tej.open(browser, '/profile', { colorScheme: 'light' });
  await expect(page.getByRole('radio', { name: 'Automatic' })).toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await context.close();
});

test('Screens: a payment that fails to save keeps everything that was typed', async ({ browser, baseURL }) => {
  const { tej, asha } = await life(baseURL!);
  const { page, context } = await tej.open(browser, `/settle?person=${asha.id}&scope=direct`);
  await top(page).getByLabel('Amount in rupees').click();
  await page.waitForTimeout(100);
  await page.keyboard.type('120.50');
  await top(page).getByRole('radio', { name: 'Cash' }).click();
  await top(page).getByLabel('Note (optional)').fill('At the station');
  await page.route('**/api/payments', r => r.fulfill({ status: 500, json: { error: { code: 'server', message: 'Something went wrong. Nothing was saved, so you can try again' } } }), { times: 1 });
  const go = top(page).getByRole('button', { name: 'Record that you paid' });
  await go.click();
  await expect(top(page).getByRole('alert')).toContainText('Nothing was saved');
  await expect(top(page).getByLabel('Amount in rupees')).toHaveValue('120.50');
  await expect(top(page).getByLabel('Note (optional)')).toHaveValue('At the station');
  await expect(top(page).getByRole('radio', { name: 'Cash' })).toBeChecked();
  await go.click();
  await expect(top(page).getByText('Waiting for Asha to confirm')).toBeVisible();
  expect((await tej.snapshot()).pending).toMatchObject([{ amount: 12050, method: 'cash', note: 'At the station' }]);
  await context.close();
});

/** Names of the events the page sent. */
const sent = (page: Page) => { const names: string[] = []; page.on('request', r => { if (r.url().endsWith('/api/events')) names.push(r.postDataJSON().name); }); return names; };

test('Watching: a crash outside of drawing a screen is recorded', async ({ browser, baseURL }) => {
  const { page, context } = await (await prd(baseURL!, 'Tej')).open(browser);
  await show(page, '/splits');
  const names = sent(page);
  await page.evaluate(() => { setTimeout(() => { throw new Error('broken button'); }); void Promise.reject(new Error('broken save')); });
  await page.waitForTimeout(1500);
  await context.close();
  expect(names).toContain('crash');
});

test('Watching: a receipt that could not be read is recorded', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const { page, context } = await (await prd(baseURL!, 'Tej')).open(browser, '/', { serviceWorkers: 'block' });
  await context.route('**/ocr/**', r => r.abort());
  await show(page, '/receipt');
  const names = sent(page);
  await page.locator('input[type=file]').first().setInputFiles('public/icon-512.png');
  await expect(page.getByText('We could not read this one')).toBeVisible({ timeout: 45_000 });
  await page.waitForTimeout(1000);
  await context.close();
  expect(names).toContain('receipt-read-failed');
});

test('B10: the owner of a group records a payment between two friends without the app, from Simplify', async ({ browser, baseURL }) => {
  const tej = await prd(baseURL!, 'Tej');
  const [ravi, bala] = [await guest(tej, 'Ravi'), await guest(tej, 'Bala')];
  const goa = uuid();
  await tej.send('post', '/groups', { id: goa, name: 'Goa', type: 'travel', memberIds: [ravi, bala] });
  await bill(tej, { title: 'Boat', total: 50000, people: [ravi, bala], groupId: goa, payer: ravi });
  const { page, context } = await tej.open(browser);
  await show(page, `/group/${goa}/simplify`);
  await page.getByRole('button', { name: 'Record that Bala paid Ravi' }).click();
  await expect(page.getByText('This settles it in full')).toBeVisible();
  expect(await problems(page)).toEqual([]);
  await page.getByRole('button', { name: 'Record that Bala paid', exact: true }).click();
  await expect(page.getByText('Waiting for Ravi to confirm')).toBeVisible();
  await page.getByRole('button', { name: 'Send link to Ravi' }).click();
  await expect(page.getByRole('dialog')).toContainText('Bala paid you');
  await context.close();
});

test('Rule 2: a saved bill shows who got the leftover paisa', async ({ browser, baseURL }) => {
  const tej = await prd(baseURL!, 'Tej');
  const [ravi, bala] = [await guest(tej, 'Ravi'), await guest(tej, 'Bala')];
  const { id } = await bill(tej, { title: 'Tea', total: 10000, people: [tej.id, ravi, bala] });
  const { page, context } = await tej.open(browser);
  await show(page, '/bill/' + id);
  await expect(top(page).getByText('share, 1 paisa more')).toHaveCount(1);
  await context.close();
});

test('Swipe actions: a friend in Splits slides aside to settle, and More offers the same', async ({ browser, baseURL }) => {
  const tej = await prd(baseURL!, 'Tej');
  const ravi = await guest(tej, 'Ravi');
  await bill(tej, { title: 'Tea', total: 10000, people: [tej.id, ravi] });
  const { page, context } = await tej.open(browser);
  await show(page, '/splits?tab=people');
  expect(await problems(page)).toEqual([]);
  await page.getByRole('button', { name: 'More for Ravi' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Add bill' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Settle' }).click();
  await expect(page).toHaveURL(new RegExp('/settle\\?person=' + ravi));
  await show(page, '/splits?tab=people');
  const box = (await top(page).locator('.swipe .li').boundingBox())!;
  await page.mouse.move(box.x + 200, box.y + 30);
  await page.mouse.down();
  for (const dx of [180, 140, 90, 40]) { await page.mouse.move(box.x + dx, box.y + 30); await page.waitForTimeout(40); }
  await page.mouse.up();
  await page.locator('.swipe .acts').getByRole('button', { name: 'Add bill' }).click();
  await expect(page).toHaveURL(new RegExp('/add\\?person=' + ravi));
  await context.close();
});
