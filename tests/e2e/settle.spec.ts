import { expect, test, type Locator, type Page } from '@playwright/test';
import type { PaymentDetail } from '../../shared/api';
import { befriend, bill, group, guest, leaveNoOne, user, type User } from './groups.helper';

test.afterEach(({ browser }) => leaveNoOne(browser));

/** Payments made elsewhere: recorded by one person, confirmed by the one who got the money. */

const main = (page: Page) => page.locator('main:not([inert])');
/** An amount box selects its text a moment after it is tapped, so typing replaces it. */
const type = async (box: Locator, value: string) => { await box.click(); await box.page().waitForTimeout(60); await box.fill(value); };
const amount = (page: Page) => main(page).getByLabel('Amount in rupees');
const idOf = (page: Page) => page.url().match(/payment\/([0-9a-f-]{36})$/)![1];
const read = async (u: User, id: string) => (await u.call<PaymentDetail>('GET', `/payments/${id}`)).payment;
/** Asha owes Tej ₹800 directly and ₹500 in Goa Trip. */
async function owing(browser: import('@playwright/test').Browser) {
  const [tej, asha] = [await user(browser, 'Tej'), await user(browser, 'Asha')];
  await befriend(tej, asha);
  await tej.call('PATCH', '/me', { upi: 'tej@okbank' });
  const goa = await group(tej, 'Goa Trip', [asha.id]);
  await asha.call('POST', `/groups/${goa}/join`);
  await bill(tej, 'Hotel', 160000, [tej.id, asha.id]);
  await bill(tej, 'Dinner', 100000, [tej.id, asha.id], { groupId: goa });
  return { tej, asha, goa };
}
const owed = async (u: User) => Object.fromEntries((await u.snap()).balances.map(b => [b.scope, b.amount]));

test('Asha pays, and the balance changes only after Tej confirms', async ({ browser }) => {
  const { tej, asha, goa } = await owing(browser);
  const a = asha.page;
  await a.goto('/#/settle');
  await main(a).getByRole('button', { name: /^Tej/ }).click();
  await expect(main(a).getByText('Split does not move money')).toBeVisible();
  await expect(main(a).getByText('tej@okbank')).toBeVisible();
  await main(a).getByRole('button', { name: 'Show QR code' }).click();
  await expect(main(a).getByRole('img', { name: 'QR code to pay tej@okbank' })).toBeVisible();
  await expect(amount(a)).toHaveValue('1,300');
  // Only the direct part, and never more than is owed.
  await main(a).getByRole('checkbox', { name: /Goa Trip/ }).uncheck();
  await expect(amount(a)).toHaveValue('800');
  await type(amount(a), '900');
  await expect(main(a).getByText('You owe only ₹800 here').first()).toBeVisible();
  await expect(main(a).getByRole('button', { name: 'Record that you paid' })).toBeDisabled();
  await type(amount(a), '300');
  await expect(main(a).getByText('Part payment. ₹500 is left')).toBeVisible();
  await expect(main(a).getByText('After: You owe ₹500')).toBeVisible();
  await main(a).getByRole('button', { name: 'Max ₹800' }).click();
  await main(a).getByRole('button', { name: 'Record that you paid' }).dblclick();
  await expect(main(a).getByText('Waiting for Tej to confirm')).toBeVisible();
  await expect(a.getByText(/successful/i)).toHaveCount(0);
  const id = idOf(a);
  expect(await owed(tej)).toEqual({ direct: 80000, [goa]: 50000 });

  // It already counts towards the limit, so it cannot be recorded twice.
  await a.goto(`/#/settle?person=${tej.id}`);
  await expect(main(a).getByText('A payment is already waiting')).toBeVisible();
  await expect(amount(a)).toHaveValue('500');
  await a.goto(`/#/payment/${id}`);
  await expect(main(a).getByText('Pending')).toBeVisible();

  const t = tej.page;
  await t.goto(`/#/payment/${id}`);
  await main(t).getByRole('button', { name: 'Confirm ₹800' }).click();
  await expect(main(t).getByText('Confirmed', { exact: true })).toBeVisible();
  await expect(main(a).getByText('Confirmed', { exact: true })).toBeVisible();
  expect(await owed(tej)).toEqual({ [goa]: 50000 });
});

test('part of several balances: the parts can be moved, and swiping works too', async ({ browser }) => {
  const { tej, asha, goa } = await owing(browser);
  const a = asha.page;
  await a.goto(`/#/settle?person=${tej.id}`);
  await type(amount(a), '900');
  const [direct, trip] = [main(a).getByLabel('Part for Direct bills'), main(a).getByLabel('Part for Goa Trip')];
  await expect(direct).toBeVisible();
  await type(direct, '500');
  await expect(main(a).getByRole('button', { name: 'Record that you paid' })).toBeDisabled();
  await type(trip, '400');
  await expect(main(a).getByText('Adds up')).toBeVisible();
  const knob = main(a).locator('.knob');
  await knob.scrollIntoViewIfNeeded();
  await a.waitForTimeout(400);
  const [from, track] = [(await knob.boundingBox())!, (await main(a).locator('.track').boundingBox())!];
  await a.mouse.move(from.x + 20, from.y + 20);
  await a.mouse.down();
  await a.mouse.move(track.x + track.width / 2, from.y + 20, { steps: 8 });
  await a.mouse.move(track.x + track.width + 10, from.y + 20, { steps: 8 });
  await a.mouse.up();
  await expect(main(a).getByText('Waiting for Tej to confirm')).toBeVisible();
  const p = await read(asha, idOf(a));
  expect(Object.fromEntries(p.allocations.map(x => [x.scope, x.amount]))).toEqual({ direct: 50000, [goa]: 40000 });
});

test('not received changes nothing, and correcting asks again', async ({ browser }) => {
  const { tej, asha } = await owing(browser);
  const a = asha.page;
  await a.goto(`/#/settle?person=${tej.id}&scope=direct`);
  await main(a).getByRole('radio', { name: 'Cash' }).click();
  await main(a).getByRole('button', { name: 'Record that you paid' }).click();
  await expect(main(a).getByText('Waiting for Tej to confirm')).toBeVisible();
  await main(a).getByRole('button', { name: 'Correct' }).click();
  await type(amount(a), '700');
  await expect(main(a).getByText('Say why you are correcting it')).toBeVisible();
  await main(a).getByLabel('Reason for the correction').fill('Typed the wrong amount');
  await main(a).getByRole('button', { name: 'Save the correction' }).click();
  await expect(main(a).getByText('Amount changed from ₹800 to ₹700')).toBeVisible();
  const id = idOf(a);
  expect(await read(asha, id)).toMatchObject({ amount: 70000, method: 'cash', status: 'pending', version: 2 });

  const t = tej.page;
  await t.goto(`/#/payment/${id}`);
  await main(t).getByRole('button', { name: 'Not received' }).click();
  const sheet = t.getByRole('dialog', { name: 'Not received?' });
  await sheet.getByLabel('Reason (optional)').fill('Nothing yet');
  await sheet.getByRole('button', { name: 'Not received' }).click();
  await expect(main(t).getByText('Not received', { exact: true })).toBeVisible();
  await expect(main(a).getByText('Tej did not receive it')).toBeVisible();
  expect((await owed(tej)).direct).toBe(80000);
});

test('the receiver records it, so it counts at once, and can cancel it with a reason', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  const ravi = await guest(tej, 'Ravi');
  await bill(tej, 'Cab', 80000, [tej.id, ravi]);
  const { page } = tej;
  await page.goto(`/#/settle?person=${ravi}`);
  await expect(main(page).getByText('Ravi paid you ₹400', { exact: true })).toBeVisible();
  await main(page).getByRole('button', { name: 'Record that Ravi paid' }).click();
  await expect(main(page).getByText('Confirmed', { exact: true })).toBeVisible();
  expect((await tej.snap()).balances).toEqual([]);
  await main(page).getByRole('button', { name: 'Cancel payment' }).click();
  const sheet = page.getByRole('dialog', { name: 'Cancel this payment?' });
  await sheet.getByRole('button', { name: 'Cancel payment' }).click();
  await expect(sheet.getByText('Say why you are cancelling it')).toBeVisible();
  await sheet.getByLabel('Reason').fill('Recorded twice');
  await sheet.getByRole('button', { name: 'Cancel payment' }).click();
  await expect(main(page).getByText('This payment was cancelled')).toBeVisible();
  expect((await tej.snap()).balances).toHaveLength(1);
});

test('a guest confirms by link', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  const ravi = await guest(tej, 'Ravi');
  await bill(tej, 'Cab', 80000, [tej.id, ravi], { payers: [{ id: ravi, amount: 80000 }] });
  const { page } = tej;
  await page.goto(`/#/settle?person=${ravi}`);
  await main(page).getByRole('button', { name: 'Record that you paid' }).click();
  await main(page).getByRole('button', { name: 'Send link to Ravi' }).click();
  const url = decodeURIComponent((await page.getByRole('dialog', { name: 'Send to Ravi' }).getByRole('link', { name: 'Email' }).getAttribute('href'))!);
  const code = url.split('/open/')[1];
  await page.getByRole('dialog', { name: 'Send to Ravi' }).getByRole('button', { name: 'Close' }).click();
  const r = await page.request.post(`/api/open/${code}`, { headers: { origin: test.info().project.use.baseURL! }, data: { changeId: crypto.randomUUID(), reply: 'confirm' } });
  expect(r.ok(), await r.text()).toBe(true);
  await expect(main(page).getByText('Confirmed', { exact: true })).toBeVisible();
  expect((await tej.snap()).balances).toEqual([]);
});
