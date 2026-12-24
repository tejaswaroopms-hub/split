import { expect, test, type Locator, type Page } from '@playwright/test';
import type { BillDetail } from '../../shared/api';
import { befriend, bill, group, guest, leaveNoOne, user, type User } from './groups.helper';

test.afterEach(({ browser }) => leaveNoOne(browser));

/** Adding, changing, disputing and deleting bills, as people do it on their phones. */

const main = (page: Page) => page.locator('main:not([inert])');
/** An amount box selects its text a moment after it is tapped, so typing replaces it. */
const type = async (box: Locator, value: string) => { await box.click(); await box.page().waitForTimeout(60); await box.fill(value); };
const amount = (page: Page) => main(page).getByLabel('Amount in rupees');
const share = (page: Page, name: string) => main(page).getByLabel(`Share for ${name}`, { exact: true });
const save = (page: Page) => main(page).getByRole('button', { name: 'Save bill' });
const idOf = (page: Page) => page.url().match(/bill\/([0-9a-f-]{36})$/)![1];
const read = async (u: User, id: string) => (await u.call<BillDetail>('GET', `/bills/${id}`)).bill;
const titles = async (u: User) => (await u.call<{ items: { title: string }[] }>('GET', '/bills')).items.map(b => b.title);
/** Goa Trip with four friends, two of them on Split. */
async function trip(browser: import('@playwright/test').Browser) {
  const [tej, asha] = [await user(browser, 'Tej'), await user(browser, 'Asha')];
  await befriend(tej, asha);
  const [ravi, meera] = [await guest(tej, 'Ravi'), await guest(tej, 'Meera')];
  const goa = await group(tej, 'Goa Trip', [asha.id, ravi, meera]);
  await asha.call('POST', `/groups/${goa}/join`);
  return { tej, asha, ravi, meera, goa };
}

test('an equal bill in a group: save stays off until it is complete, and a double tap saves once', async ({ browser }) => {
  const { tej, ravi, goa } = await trip(browser);
  const { page } = tej;
  let posts = 0;
  await page.route('**/api/bills', r => { if (r.request().method() === 'POST') posts++; return r.fallback(); });
  await page.goto(`/#/add?group=${goa}`);
  await expect(main(page).getByText('Enter the amount', { exact: true })).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await type(amount(page), '100.01');
  await expect(main(page).getByText('Say what the bill was for')).toBeVisible();
  await main(page).getByLabel('What was it for?').fill('Dinner at Toit');
  await expect(main(page).getByRole('button', { name: 'Category: Food. Change' })).toBeVisible();
  await expect(share(page, 'You')).toHaveValue('25.01');
  await expect(main(page).getByText('1 paisa more')).toHaveCount(1);
  await expect(main(page).getByText('Get ₹75')).toBeVisible();
  await expect(main(page).getByText('Owes ₹25', { exact: true })).toHaveCount(3);
  await save(page).dblclick();
  await expect(main(page).getByRole('heading', { name: 'Dinner at Toit' })).toBeVisible();
  expect(posts).toBe(1);
  expect(await titles(tej)).toEqual(['Dinner at Toit']);
  expect(await read(tej, idOf(page))).toMatchObject({ total: 10001, groupId: goa, method: 'equal', shares: { [tej.id]: 2501, [ravi]: 2500 } });
});

test('a direct bill with exact amounts, a new friend by name, several payers, and me not sharing', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  const { page } = tej;
  await page.goto('/#/add');
  await type(amount(page), '3000');
  await main(page).getByLabel('What was it for?').fill('Cab to the airport');
  await expect(main(page).getByText('Add someone to split with')).toBeVisible();
  for (const name of ['Ravi', 'Meera']) {
    await main(page).getByRole('button', { name: 'Someone else' }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Who shares it?' });
    await sheet.getByRole('searchbox').fill(name);
    await sheet.getByRole('button', { name: `Add “${name}”` }).click();
    await expect(sheet.getByRole('checkbox', { name })).toBeChecked();
    await sheet.getByRole('button', { name: /^Done/ }).click();
    await expect(sheet).toHaveCount(0);
  }
  await type(share(page, 'Ravi'), '500');
  await expect(share(page, 'You')).toHaveValue('1,250');
  await expect(share(page, 'Meera')).toHaveValue('1,250');
  await type(share(page, 'Ravi'), '4000');
  await expect(main(page).getByText('The shares are ₹1,000 too much')).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await type(share(page, 'Ravi'), '500');

  // Two people paid. What they paid must add up to the total.
  await main(page).getByRole('button', { name: 'Several people paid' }).click();
  const paid = main(page).getByRole('group', { name: 'Who paid' });
  await paid.getByRole('button', { name: 'Ravi' }).click();
  await type(main(page).getByLabel('You paid', { exact: true }), '1800');
  await expect(main(page).getByLabel('Ravi paid', { exact: true })).toHaveValue('1,200');
  await type(main(page).getByLabel('Ravi paid', { exact: true }), '1000');
  await expect(main(page).getByText('₹200 still to assign to a payer')).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await type(main(page).getByLabel('Ravi paid', { exact: true }), '1200');

  // Paying without sharing the cost.
  await main(page).getByRole('switch', { name: 'Include me' }).click();
  await expect(main(page).getByText('Does not share the cost')).toBeVisible();
  await expect(main(page).getByText('Get ₹1,800')).toBeVisible();
  await save(page).click();
  await expect(main(page).getByRole('heading', { name: 'Cab to the airport' })).toBeVisible();
  const b = await read(tej, idOf(page));
  expect(b.participants).not.toContain(tej.id);
  expect(b.payers.map(p => p.amount)).toEqual([180000, 120000]);
  expect(Object.values(b.shares).sort()).toEqual([250000, 50000]);
});

test('what was typed survives a reload and leaving, and is thrown away only after asking', async ({ browser }) => {
  const { page } = await user(browser, 'Tej');
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Add bill' }).last().click();
  await type(amount(page), '450.50');
  await main(page).getByLabel('What was it for?').fill('Groceries');
  await page.waitForTimeout(500);
  await page.reload();
  await expect(main(page).getByText('Your unfinished bill')).toBeVisible();
  await expect(amount(page)).toHaveValue('450.50');
  await page.goBack();
  await expect(page.getByText('Your unfinished bill is kept on this phone')).toBeVisible();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(main(page).getByLabel('What was it for?')).toHaveValue('Groceries');
  await main(page).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('dialog', { name: 'Leave this bill?' }).getByRole('button', { name: 'Throw it away' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.getByRole('button', { name: 'Add bill' }).last().click();
  await expect(amount(page)).toHaveValue('');
});

test('₹2,000 example: one share drops to ₹200, the others rise to ₹600, with a reason and history', async ({ browser }) => {
  const { tej, asha, ravi, meera, goa } = await trip(browser);
  const id = await bill(tej, 'Dinner', 200000, [tej.id, asha.id, ravi, meera], { groupId: goa });
  await asha.call('POST', `/bills/${id}/reply`, { reply: 'accept', version: 1 });
  const { page } = tej;
  await page.goto(`/#/bill/${id}`);
  await main(page).getByRole('button', { name: 'Edit bill' }).click();
  await expect(main(page).getByRole('button', { name: 'Check the change' })).toBeDisabled();
  await type(share(page, 'Ravi'), '200');
  await expect(share(page, 'You')).toHaveValue('600');
  await expect(share(page, 'Meera')).toHaveValue('600');
  await main(page).getByRole('button', { name: 'Check the change' }).click();
  const sheet = page.getByRole('dialog', { name: 'Check the change' });
  await expect(sheet.getByRole('row', { name: '₹500 ₹200' })).toBeVisible();
  await expect(sheet.getByRole('row', { name: '₹500 ₹600' })).toHaveCount(3);
  await expect(sheet.getByText('The total stays ₹2,000')).toBeVisible();
  await sheet.getByRole('button', { name: 'Save changes' }).click();
  await expect(sheet.getByText('Say why you are changing this')).toBeVisible();
  await sheet.getByLabel('Reason for the change').fill('Ravi ate very little');
  await sheet.getByRole('button', { name: 'Save changes' }).click();
  await expect(main(page).getByRole('heading', { name: 'Dinner' })).toBeVisible();
  expect(await read(tej, id)).toMatchObject({ version: 2, total: 200000, shares: { [tej.id]: 60000, [asha.id]: 60000, [ravi]: 20000, [meera]: 60000 } });
  await main(page).getByRole('tab', { name: 'History' }).click();
  await expect(main(page).getByText('Ravi’s share changed from ₹500 to ₹200')).toBeVisible();
  await expect(main(page).getByText('“Ravi ate very little”')).toBeVisible();

  // Asha had accepted ₹500, so she is asked again.
  await asha.page.goto(`/#/bill/${id}`);
  await expect(main(asha.page).getByText('Your share changed from ₹500 to ₹600')).toBeVisible();
  await expect(main(asha.page).getByRole('button', { name: 'Edit bill' })).toHaveCount(0);
  await main(asha.page).getByRole('button', { name: 'Accept' }).click();
  await expect(main(asha.page).getByRole('button', { name: 'Accept' })).toHaveCount(0);
  expect((await read(tej, id)).replies[asha.id]).toBe('accepted');
});

test('two people change one bill: both versions are shown, and either can win', async ({ browser }) => {
  // Asha owns the group and Tej added the bill, so both may change it.
  const [tej, asha] = [await user(browser, 'Tej'), await user(browser, 'Asha')];
  await befriend(tej, asha);
  const flat = await group(asha, 'Flat', [tej.id]);
  await tej.call('POST', `/groups/${flat}/join`);
  const id = await bill(tej, 'Rent', 100000, [tej.id, asha.id], { groupId: flat });
  const change = async (u: User, total: string) => {
    await type(amount(u.page), total);
    await main(u.page).getByRole('button', { name: 'Check the change' }).click();
    await u.page.getByLabel('Reason for the change').fill('Wrong amount');
    await u.page.getByRole('button', { name: 'Save changes' }).click();
  };
  for (const u of [tej, asha]) { await u.page.goto(`/#/bill/${id}/edit`); await expect(amount(u.page)).toHaveValue('1,000'); }
  await change(asha, '1200');
  await expect(main(asha.page).getByRole('heading', { name: 'Rent' })).toBeVisible();
  await change(tej, '1400');
  const sheet = tej.page.getByRole('dialog', { name: 'This was changed' });
  await expect(sheet.getByText('Asha saved a change while you were editing')).toBeVisible();
  await expect(sheet.getByRole('row', { name: '₹1,400 ₹1,200' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Keep mine' }).click();
  await expect(main(tej.page).getByRole('heading', { name: 'Rent' })).toBeVisible();
  expect(await read(tej, id)).toMatchObject({ version: 3, total: 140000 });

  for (const u of [tej, asha]) { await u.page.goto(`/#/bill/${id}/edit`); await expect(amount(u.page)).toHaveValue('1,400'); }
  await change(asha, '1500');
  await expect(main(asha.page).getByRole('heading', { name: 'Rent' })).toBeVisible();
  await change(tej, '1600');
  await sheet.getByRole('button', { name: 'Use the saved one' }).click();
  await expect(main(tej.page).getByText('₹1,500.00')).toBeVisible();
  expect(await read(tej, id)).toMatchObject({ version: 4, total: 150000 });
});

test('a dispute sets the share aside until it is sorted out', async ({ browser }) => {
  const [tej, asha] = [await user(browser, 'Tej'), await user(browser, 'Asha')];
  await befriend(tej, asha);
  const id = await bill(tej, 'Movie', 80000, [tej.id, asha.id]);
  expect((await tej.snap()).balances).toEqual([expect.objectContaining({ from: asha.id, amount: 40000 })]);
  const a = asha.page;
  await a.goto(`/#/bill/${id}`);
  await main(a).getByRole('button', { name: 'Dispute' }).click();
  const ask = a.getByRole('dialog', { name: 'Dispute this bill' });
  await ask.getByRole('button', { name: 'Send dispute' }).click();
  await expect(ask.getByText('Write something first')).toBeVisible();
  await ask.getByLabel('What is wrong?').fill('I was not there');
  await ask.getByRole('button', { name: 'Send dispute' }).click();
  await expect(main(a).getByText('Your share is set aside until this is sorted out')).toBeVisible();
  expect((await tej.snap()).balances).toEqual([]);

  const t = tej.page;
  await t.goto(`/#/bill/${id}`);
  await expect(main(t).getByText('Asha disputed their share')).toBeVisible();
  await expect(main(t).getByText('“I was not there”')).toBeVisible();
  await main(t).getByRole('button', { name: 'Reply' }).click();
  await main(t).getByLabel('Write a comment').fill('You were, look at the photo');
  await main(t).getByRole('button', { name: 'Send' }).click();
  // Asha sees it without doing anything.
  await main(a).getByRole('tab', { name: /Comments/ }).click();
  await expect(main(a).getByText('You were, look at the photo')).toBeVisible();
  await main(t).getByRole('button', { name: 'Mark as sorted out' }).click();
  await expect(main(t).getByText('Asha disputed their share')).toHaveCount(0);
  await expect(main(a).getByText('Your share is set aside until this is sorted out')).toHaveCount(0);
  expect((await tej.snap()).balances).toEqual([expect.objectContaining({ from: asha.id, amount: 40000 })]);
});

test('delete, undo, and delete again', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  const id = await bill(tej, 'Snacks', 50000, [tej.id, await guest(tej, 'Ravi')]);
  const { page } = tej;
  await page.goto(`/#/bill/${id}`);
  const remove = async () => {
    await main(page).getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('dialog', { name: 'Snacks' }).getByRole('button', { name: 'Delete bill' }).click();
    await page.getByRole('dialog', { name: 'Delete this bill?' }).getByRole('button', { name: 'Delete' }).click();
    await expect(main(page).getByText('This bill was deleted')).toBeVisible();
  };
  await remove();
  expect((await tej.snap()).balances).toEqual([]);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(main(page).getByText('This bill was deleted')).toHaveCount(0);
  expect((await tej.snap()).balances).toHaveLength(1);
  await remove();
  await main(page).getByRole('button', { name: 'Restore' }).click();
  await expect(main(page).getByText('This bill was deleted')).toHaveCount(0);
});

test('offline: a bill is saved on the phone and sent once when back', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  await guest(tej, 'Ravi');
  const { page } = tej;
  await page.goto('/#/add');
  await expect(amount(page)).toBeVisible();
  // Load the bill page first: on the shared app nothing works offline that was not opened before.
  await page.evaluate(() => { location.hash = '#/bill/none'; });
  await expect(main(page).getByText('Bill not found')).toBeVisible();
  await page.goBack();
  await expect(amount(page)).toBeVisible();
  let posts = 0;
  await page.context().route('**/api/bills', r => { if (r.request().method() === 'POST') posts++; return r.fallback(); });
  await page.context().setOffline(true);
  await type(amount(page), '800');
  await main(page).getByLabel('What was it for?').fill('Cab');
  await main(page).getByRole('group', { name: 'Who shares it' }).getByRole('button', { name: 'Ravi' }).click();
  await main(page).getByRole('button', { name: 'Save on this phone' }).click();
  await expect(main(page).getByText('Waiting to be sent')).toBeVisible();
  await page.context().setOffline(false);
  await expect(main(page).getByRole('tab', { name: 'History' })).toBeVisible({ timeout: 20_000 });
  expect(posts).toBe(1);
  expect(await titles(tej)).toEqual(['Cab']);
});

test('a failed save keeps everything, and a guest gets a link', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  await guest(tej, 'Ravi');
  const { page } = tej;
  let fail = true;
  await page.route('**/api/bills', r => (r.request().method() === 'POST' && fail ? r.fulfill({ status: 422, json: { error: { code: 'invalid', message: 'Check the date' } } }) : r.fallback()));
  await page.goto('/#/add');
  await type(amount(page), '600');
  await main(page).getByLabel('What was it for?').fill('Lunch');
  await main(page).getByRole('group', { name: 'Who shares it' }).getByRole('button', { name: 'Ravi' }).click();
  await main(page).locator('input[type=file]').first().setInputFiles('public/icon-512.png');
  await expect(main(page).getByRole('button', { name: 'Remove receipt' })).toBeVisible();
  await save(page).click();
  await expect(main(page).getByText('Check the date')).toBeVisible();
  await expect(amount(page)).toHaveValue('600');
  fail = false;
  await main(page).getByRole('button', { name: 'Try again' }).click();
  await expect(main(page).getByText('Tap to enlarge')).toBeVisible();
  await expect(main(page).getByText('Not on Split')).toBeVisible();
  await main(page).getByRole('button', { name: 'Send link to Ravi' }).click();
  const sheet = page.getByRole('dialog', { name: 'Send to Ravi' });
  await expect(sheet.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=.*open%2F/);
  const url = (await sheet.getByRole('link', { name: 'Email' }).getAttribute('href'))!;
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(main(page).getByText('Not opened')).toBeVisible();
  // Ravi opens it, without an account.
  expect((await page.request.get(`/api/open/${decodeURIComponent(url).split('/open/')[1]}`)).ok()).toBe(true);
  await expect(main(page).getByText('Opened', { exact: true })).toBeVisible();
  await main(page).getByRole('button', { name: 'Cancel the link for Ravi' }).click();
  await page.getByRole('dialog', { name: 'Cancel this link?' }).getByRole('button', { name: 'Cancel link' }).click();
  await expect(main(page).getByText('Link cancelled')).toBeVisible();
});

test('a receipt that was read fills in the bill', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  await guest(tej, 'Ravi');
  const { page } = tej;
  await page.goto('/#/receipt');
  await main(page).locator('input[type=file]').first().setInputFiles('public/icon-512.png');
  await main(page).getByRole('button', { name: 'Type it instead' }).click({ timeout: 5000 }).catch(() => {});
  await type(amount(page), '540');
  await main(page).getByLabel('Paid to').fill('Blue Tokai Coffee');
  await main(page).getByRole('button', { name: 'Continue' }).click();
  await expect(main(page).getByLabel('What was it for?')).toHaveValue('Blue Tokai Coffee');
  await expect(amount(page)).toHaveValue('540');
  await expect(main(page).getByText('Tap to enlarge')).toBeVisible();
  await page.reload();
  await expect(amount(page)).toHaveValue('540');
  await main(page).getByRole('group', { name: 'Who shares it' }).getByRole('button', { name: 'Ravi' }).click();
  await save(page).click();
  await expect(main(page).getByRole('tab', { name: 'History' })).toBeVisible();
  expect(await read(tej, idOf(page))).toMatchObject({ total: 54000, category: 'chai', payee: 'Blue Tokai Coffee', receiptId: expect.any(String) });
});

test('a group made half way through keeps the bill that was being typed', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  await guest(tej, 'Ravi');
  const { page } = tej;
  await page.goto('/#/add');
  await type(amount(page), '900');
  await main(page).getByLabel('What was it for?').fill('Petrol');
  await main(page).getByRole('radio', { name: 'In a group' }).click();
  await main(page).getByRole('button', { name: 'New group' }).click();
  await expect(main(page).getByRole('heading', { name: 'New group' })).toBeVisible();
  await main(page).getByLabel('Group name').fill('Goa');
  await main(page).getByRole('checkbox', { name: /Ravi/ }).check();
  await main(page).getByRole('button', { name: 'Create group' }).click();
  await expect(main(page).getByLabel('What was it for?')).toHaveValue('Petrol');
  await expect(amount(page)).toHaveValue('900');
  await expect(main(page).getByRole('button', { name: 'Goa', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await save(page).click();
  await expect(main(page).getByRole('heading', { name: 'Petrol' })).toBeVisible();
});
