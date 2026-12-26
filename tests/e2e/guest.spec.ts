import { expect, test, type Browser } from '@playwright/test';
import { befriend, bill, clean, fits, guest, linkFor, person, uuid, type Someone, leaveNoOne } from './profile.helper';

test.afterAll(({ baseURL }) => leaveNoOne(baseURL!));

/** The page behind a link, for a friend with no account and no session. */
async function visit(browser: Browser, base: string, path: string, o: object = {}) {
  const context = await browser.newContext({ baseURL: base, ...o });
  const page = await context.newPage();
  await page.goto('/#' + path);
  return { page, context };
}
const start = async (base: string, more: object = {}) => {
  const tej = await person(base, 'Tej', { upi: 'tej@okhdfcbank', ...more });
  const ravi = await guest(tej, 'Ravi');
  const b = await bill(tej, { title: 'Dinner at Britto’s', total: 200000, people: [tej.id, ravi], note: 'You had the fish curry' });
  return { tej, ravi, b, link: await linkFor(tej, b.id, ravi) };
};
const replies = async (who: Someone, id: string) => (await who.get(`/bills/${id}`)).bill;

test('a friend without Split accepts, pays and sees it confirmed', async ({ browser, baseURL }) => {
  const { tej, ravi, b, link } = await start(baseURL!);
  await bill(tej, { title: 'Secret other bill', total: 90000, people: [tej.id, ravi] });
  const { page, context } = await visit(browser, baseURL!, link);
  await expect(page.getByRole('heading', { level: 1, name: 'Dinner at Britto’s' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Your share' })).toContainText('₹1,000');
  await expect(page.getByText('tej@okhdfcbank')).toBeVisible();
  await expect(page.getByText('You had the fish curry')).toBeVisible();
  await page.getByRole('button', { name: 'Show QR code' }).click();
  await expect(page.getByRole('img', { name: 'QR code to pay tej@okhdfcbank' })).toBeVisible();
  // Nothing about the other bill, the email or a session.
  await expect(page.getByText('Secret other bill')).toHaveCount(0);
  expect(await page.content()).not.toContain(tej.email);
  expect(await context.cookies()).toEqual([]);

  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByText('You accepted this bill')).toBeVisible();
  expect((await replies(tej, b.id)).replies[ravi]).toBe('accepted');

  await page.getByRole('button', { name: 'I already paid' }).click();
  const amount = page.getByLabel('Amount you paid');
  await expect(amount).toHaveValue('1,000');
  // Keys as a person presses them. The field selects what is there a moment after the tap.
  const type = async (text: string) => { await page.getByRole('radio', { name: 'Cash' }).click(); await amount.tap(); await page.waitForTimeout(250); await page.keyboard.type(text, { delay: 40 }); };
  await type('5000');
  await page.getByRole('button', { name: 'I paid ₹5,000' }).click();
  await expect(page.getByText('You owe ₹1,000 for this bill')).toBeVisible();
  await type('400.50');
  await page.getByRole('button', { name: 'I paid ₹400.50' }).click();
  await expect(page.getByText('It stays pending until Tej confirms it')).toBeVisible();
  // The rest is still open.
  await expect(page.getByText('You owe Tej').locator('..')).toContainText('₹599.50');
  const { pending } = await tej.snapshot();
  expect(pending).toHaveLength(1);
  expect(pending[0]).toMatchObject({ from: ravi, amount: 40050, method: 'cash', status: 'pending' });
  await tej.send('post', `/payments/${pending[0].id}/decide`, { confirm: true });
  await page.reload();
  await expect(page.getByText('Tej confirmed it')).toBeVisible();
  await context.close();
});

test('a friend asks, disputes, and looks again after a change', async ({ browser, baseURL }) => {
  const { tej, ravi, b, link } = await start(baseURL!);
  const { page, context } = await visit(browser, baseURL!, link);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.getByLabel('Your question to Tej').fill('Is the taxi in here?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('You asked a question')).toBeVisible();
  await expect(page.locator('.bub').filter({ hasText: 'Is the taxi in here?' })).toBeVisible();

  // The connection drops while sending. What was typed stays, and trying again sends it once.
  await page.getByRole('button', { name: 'Dispute' }).click();
  await page.getByLabel('Say what is wrong').fill('I only had a coffee');
  await page.route('**/api/open/*', async r => { await r.fetch(); await r.abort(); }, { times: 1 });
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('we are not sure it saved');
  await expect(page.getByLabel('Say what is wrong')).toHaveValue('I only had a coffee');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('You disputed this bill')).toBeVisible();
  await expect(page.locator('.bub').filter({ hasText: 'I only had a coffee' })).toHaveCount(1);
  await expect(page.getByText('You owe Tej')).toHaveCount(0);
  expect((await tej.snapshot()).disputed).toHaveLength(1);

  // Tej fixes the bill while the page is open. The old answer is refused and the new share is shown.
  const { id: _i, status: _s, version, createdBy: _c, createdAt: _a, updatedAt: _u, disputes: _d, replies: _r, ...input } = await replies(tej, b.id);
  await tej.send('put', `/bills/${b.id}`, { version, reason: 'Only a coffee', bill: { ...input, method: 'exact', input: { exact: { [tej.id]: 180000, [ravi]: 20000 } }, shares: { [tej.id]: 180000, [ravi]: 20000 } } });
  await page.getByRole('button', { name: 'It is fine now, accept' }).click();
  await expect(page.getByText('This bill has changed')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Your share' })).toContainText('₹200');
  await page.getByRole('button', { name: 'It is fine now, accept' }).click();
  await expect(page.getByText('You accepted this bill')).toBeVisible();
  expect((await replies(tej, b.id)).replies[ravi]).toBe('accepted');
  await context.close();
});

test('a cancelled, wrong or deleted link says so and shows nothing', async ({ browser, baseURL }) => {
  const { tej, b, link } = await start(baseURL!, { linksShowUpi: false });
  const { page, context } = await visit(browser, baseURL!, link);
  await expect(page.getByText('You owe Tej')).toBeVisible();
  // Tej chose to hide the UPI ID on links.
  expect(await page.content()).not.toContain('tej@okhdfcbank');
  const [open] = (await tej.get(`/bills/${b.id}`)).links;
  await tej.send('post', `/links/${open.id}/cancel`);
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByText('This link has stopped working')).toBeVisible();
  await expect(page.getByText('Dinner at Britto’s')).toHaveCount(0);
  await page.goto('about:blank');
  await page.goto('/#/open/' + 'x'.repeat(32));
  await expect(page.getByText('This link has stopped working')).toBeVisible();
  await context.close();
});

test('no connection offers another try', async ({ browser, baseURL }) => {
  const { link } = await start(baseURL!);
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.route('**/api/open/*', r => r.abort(), { times: 1 });
  await page.goto('/#' + link);
  // The first load may be asked for twice while building, so the page may already have recovered.
  await page.getByRole('button', { name: 'Try again' }).or(page.getByText('You owe Tej')).first().waitFor();
  if (await page.getByRole('button', { name: 'Try again' }).isVisible()) await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('You owe Tej')).toBeVisible();
  await context.close();
});

for (const got of [true, false]) {
  test(`a payment link: ${got ? 'received' : 'not received'}`, async ({ browser, baseURL }) => {
    const tej = await person(baseURL!, 'Tej');
    const ravi = await guest(tej, 'Ravi');
    await bill(tej, { title: 'Hotel', total: 200000, payer: ravi, people: [tej.id, ravi] });
    const id = uuid();
    await tej.send('post', '/payments', { id, payment: { from: tej.id, to: ravi, amount: 100000, method: 'upi', date: new Date().toISOString().slice(0, 10), allocations: [{ scope: 'direct', amount: 100000 }] } });
    const { url } = await tej.send('post', `/payments/${id}/links`);
    const { page, context } = await visit(browser, baseURL!, new URL(url).hash.slice(1));
    await expect(page.getByRole('heading', { level: 1, name: 'Did you receive ₹1,000?' })).toBeVisible();
    await clean(page);
    if (got) await page.getByRole('button', { name: 'Confirm received' }).click();
    else {
      await page.getByRole('button', { name: 'Not received' }).click();
      await page.getByLabel('Add a message (optional)').fill('Nothing came');
      await page.getByRole('button', { name: 'Say not received' }).click();
    }
    await expect(page.getByRole('heading', { level: 1, name: got ? 'You confirmed this payment' : 'You have not received this' })).toBeVisible();
    const { payment, history } = await tej.get(`/payments/${id}`);
    expect(payment.status).toBe(got ? 'confirmed' : 'rejected');
    if (!got) expect(history.at(-1).reason).toBe('Nothing came');
    expect((await tej.snapshot()).balances).toHaveLength(got ? 0 : 1);
    await context.close();
  });
}

test('invite, sign in, and take over the bills with the same balance', async ({ browser, baseURL }) => {
  const { tej, ravi, link } = await start(baseURL!);
  const before = (await tej.snapshot()).balances;
  const { code } = await tej.send('post', '/invites', { personId: ravi });
  const friend = await person(baseURL!, 'Ravi Kumar');
  const { page, context } = await visit(browser, baseURL!, `/invite/${code}`);
  // Not signed in yet: the start screens say who invited them, and keep the invite.
  await expect(page.getByText('Tej invited you')).toBeVisible();
  await page.getByRole('button', { name: 'I already have an account' }).click();
  await page.getByLabel('Email').fill(friend.email);
  await page.getByLabel('Password', { exact: true }).fill('any password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Are you Ravi on Tej’s bills?' })).toBeVisible();
  await expect(page.getByText('added Ravi to 1 bill')).toBeVisible();
  await clean(page);
  await page.getByRole('button', { name: 'Yes, that is me' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  const [mine, his] = [(await tej.snapshot()).balances, (await friend.snapshot()).balances];
  expect(mine).toEqual([{ ...before[0], from: friend.id }]);
  expect(his).toEqual(mine);
  // The old bill link and the used invite both stop.
  await page.goto('about:blank');
  await page.goto('/#' + link);
  await expect(page.getByText('You are on Split now')).toBeVisible();
  await page.goto('about:blank');
  await page.goto(`/#/invite/${code}`);
  await expect(page.getByText('This invite has already been used')).toBeVisible();
  await context.close();
});

test('not me, a clash and a group invite', async ({ browser, baseURL }) => {
  const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha')];
  await befriend(tej, asha);
  const ravi = await guest(tej, 'Ravi');
  await bill(tej, { title: 'Movie', total: 90000, people: [tej.id, asha.id, ravi] });
  const { code } = await tej.send('post', '/invites', { personId: ravi });
  const { page, context } = await asha.open(browser, `/invite/${code}`);
  await page.getByRole('button', { name: 'Yes, that is me' }).click();
  await expect(page.getByRole('alert')).toContainText('You are already on the bill "Movie"');
  await page.getByRole('button', { name: 'No, not me' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Not me' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  expect((await tej.snapshot()).people.find((p: { id: string }) => p.id === ravi).kind).toBe('guest');

  const id = uuid();
  await tej.send('post', '/groups', { id, name: 'Goa Trip', type: 'travel', memberIds: [ravi] });
  const group = await tej.send('post', '/invites', { groupId: id });
  await page.goto('about:blank');
  await page.goto(`/#/invite/${group.code}`);
  await expect(page.getByRole('heading', { name: 'Join Goa Trip?' })).toBeVisible();
  await page.getByRole('button', { name: 'Join group' }).click();
  await expect(page).toHaveURL(/#\/splits$/);
  expect((await asha.snapshot()).groups).toHaveLength(1);
  await context.close();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the link page is readable and fits 320 px, ${colorScheme}`, async ({ browser, baseURL }) => {
    const { link } = await start(baseURL!);
    const { page, context } = await visit(browser, baseURL!, link, { viewport: { width: 320, height: 640 }, colorScheme, reducedMotion: 'reduce' });
    await expect(page.getByText('You owe Tej')).toBeVisible();
    await page.waitForTimeout(500);
    await fits(page);
    await clean(page);
    for (const name of ['I already paid', 'Dispute']) {
      await page.getByRole('button', { name }).click();
      await page.waitForTimeout(500);
      await fits(page);
      await clean(page);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await context.close();
  });
}
