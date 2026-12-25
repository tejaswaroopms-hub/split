import { expect, test } from '@playwright/test';
import { befriend, bill, clean, email, fits, person, theOwner, uuid, leaveNoOne } from './profile.helper';

test.afterAll(({ baseURL }) => leaveNoOne(baseURL!));

test('answers from Activity: accept a bill, confirm a payment, join a group', async ({ browser, baseURL }) => {
  const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha')];
  await befriend(tej, asha);
  const b = await bill(asha, { title: 'Lunch', total: 80000, people: [tej.id, asha.id] });
  await bill(tej, { title: 'Taxi', total: 60000, people: [tej.id, asha.id] });
  await asha.send('post', `/bills/${b.id}/comments`, { text: 'It was the big place' });
  const groupId = uuid();
  await asha.send('post', '/groups', { id: groupId, name: 'Flat 402', type: 'home', memberIds: [tej.id] });
  const { page, context } = await tej.open(browser, '/activity');
  const need = page.locator('.card');
  await expect(page.getByRole('button', { name: /Activity.*2 things need you/ })).toBeVisible();
  await need.filter({ hasText: 'Asha added Lunch' }).getByRole('button', { name: 'Accept Lunch' }).click();
  await expect(need.filter({ hasText: 'Asha added Lunch' })).toHaveCount(0);
  expect((await tej.get(`/bills/${b.id}`)).bill.replies[tej.id]).toBe('accepted');
  await need.filter({ hasText: 'Flat 402' }).getByRole('button', { name: 'Join group' }).click();
  await expect(page.getByText('Nothing needs you')).toHaveCount(0);
  await expect(need).toHaveCount(0);
  expect((await tej.snapshot()).groups.find((g: { id: string }) => g.id === groupId).members).toContainEqual({ id: tej.id, status: 'active' });

  // A payment needs a debt first.
  await bill(tej, { title: 'Hotel', total: 400000, people: [tej.id, asha.id] });
  const id = uuid();
  await asha.send('post', '/payments', { id, payment: { from: asha.id, to: tej.id, amount: 50000, method: 'upi', date: new Date().toISOString().slice(0, 10), allocations: [{ scope: 'direct', amount: 50000 }] } });
  // It arrives by itself, and asks once more before the balance moves.
  await expect(need.filter({ hasText: 'Asha says they paid you ₹500' })).toBeVisible({ timeout: 12_000 });
  await need.getByRole('button', { name: 'I received it' }).click();
  await expect(page.getByRole('dialog', { name: 'Did you receive ₹500?' })).toBeVisible();
  expect((await tej.get(`/payments/${id}`)).payment.status).toBe('pending');
  await page.getByRole('button', { name: 'Yes, received' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await tej.get(`/payments/${id}`)).payment.status).toBe('confirmed');
  await page.getByRole('radio', { name: 'Action' }).click();
  await expect(page.getByText('Nothing needs you')).toBeVisible();
  await context.close();
});

test('an amount that changed since is not accepted unseen', async ({ browser, baseURL }) => {
  const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha')];
  await befriend(tej, asha);
  const b = await bill(asha, { title: 'Lunch', total: 80000, people: [tej.id, asha.id] });
  const { page, context } = await tej.open(browser, '/activity');
  await expect(page.getByText('Your share is ₹400 of ₹800')).toBeVisible();
  // The bill changes, but this phone has not heard yet.
  await page.route('**/api/changes*', r => r.fulfill({ json: { rev: 1, items: [] } }));
  await page.route('**/api/snapshot', r => r.abort());
  const { bill: old } = await asha.get(`/bills/${b.id}`);
  const { id: _i, status: _s, version, createdBy: _c, createdAt: _a, updatedAt: _u, disputes: _d, replies: _r, ...input } = old;
  await asha.send('put', `/bills/${b.id}`, { version, reason: 'Wrong total', bill: { ...input, total: 100000, payers: [{ id: asha.id, amount: 100000 }], shares: { [tej.id]: 50000, [asha.id]: 50000 } } });
  await page.getByRole('button', { name: 'Accept Lunch' }).first().click();
  await expect(page.getByText('This bill has changed since').or(page.getByText('Now it is ₹500')).first()).toBeVisible();
  expect((await tej.get(`/bills/${b.id}`)).bill.replies[tej.id]).not.toBe('accepted');
  await context.close();
});

test('updates are read once seen, actions stay, older ones come in pages', async ({ browser, baseURL }) => {
  const [tej, asha, meera] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha'), await person(baseURL!, 'Meera')];
  await befriend(tej, asha);
  await befriend(asha, meera);
  const b = await bill(asha, { title: 'Lunch', total: 90000, people: [tej.id, asha.id, meera.id] });
  for (let i = 0; i < 40; i++) await (i % 2 ? asha : meera).send('post', `/bills/${b.id}/comments`, { text: `Message ${i}` });
  const { page, context } = await tej.open(browser, '/activity');
  await expect(page.getByText('“Message 39”')).toBeVisible();
  await expect(page.getByRole('img', { name: 'New' }).first()).toBeVisible();
  const before = (await tej.snapshot()).unread;
  await expect.poll(async () => (await tej.snapshot()).unread, { timeout: 12_000 }).toBeLessThan(before);
  expect((await tej.snapshot()).actions).toHaveLength(1);
  await expect(page.getByText('“Message 0”', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show older updates' }).click();
  await expect(page.getByText('“Message 0”', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('button', { name: 'Mark all as read' })).toHaveCount(0);
  expect((await tej.snapshot()).unread).toBe(0);
  await expect(page.getByRole('button', { name: 'Accept Lunch' })).toBeVisible();
  // A row opens its bill, and Back returns.
  await page.getByText('“Message 39”').click();
  await expect(page).toHaveURL(new RegExp(`#/bill/${b.id}`));
  await context.close();
});

test('the owner approves a waiting friend', async ({ browser, baseURL }) => {
  const owner = await theOwner(baseURL!);
  const wanted = email('waiting');
  const name = wanted.split('@')[0];
  const friend = await browser.newContext({ baseURL });
  const page = await friend.newPage();
  await page.goto('/#/start/sign');
  await page.getByLabel('Email').fill(wanted);
  await page.getByLabel('Password', { exact: true }).fill('any password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();

  const { page: mine, context } = await owner.open(browser, '/access');
  await mine.getByRole('button', { name: `Not now, ${name}` }).first().waitFor();
  const card = mine.locator('.card').filter({ hasText: wanted });
  await clean(mine);
  await card.getByRole('button', { name: `Approve ${name}` }).click();
  await expect(card).toHaveCount(0);
  await expect(mine.locator('.li').filter({ hasText: wanted })).toContainText('Allowed today');
  await context.close();

  await page.getByRole('button', { name: 'Sign in again' }).click();
  await page.getByLabel('Email').fill(wanted);
  await page.getByLabel('Password', { exact: true }).fill('any password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'What should we call you?' })).toBeVisible();
  await friend.close();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`Activity is readable and fits 320 px, ${colorScheme}`, async ({ browser, baseURL }) => {
    const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha Lakshminarayanan Subramaniam')];
    await befriend(tej, asha);
    await bill(asha, { title: 'A very long dinner at the restaurant near the beach', total: 999999900, people: [tej.id, asha.id] });
    const { page, context } = await tej.open(browser, '/activity', { viewport: { width: 320, height: 640 }, colorScheme, reducedMotion: 'reduce' });
    await expect(page.getByRole('heading', { name: 'Needs action' })).toBeVisible();
    await page.waitForTimeout(600);
    await fits(page);
    await clean(page);
    await context.close();
  });
}
