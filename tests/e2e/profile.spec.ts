import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { befriend, bill, clean, email, fits, guest, person, theOwner, leaveNoOne } from './profile.helper';

test.afterAll(({ baseURL }) => leaveNoOne(baseURL!));

const card = (name: string, line: string) => `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\n${line}\nEND:VCARD\n`;
const vcf = (text: string) => ({ name: 'contacts.vcf', mimeType: 'text/vcard', buffer: Buffer.from(text) });

test('details, QR code, appearance and privacy switches are saved', async ({ browser, baseURL }) => {
  const tej = await person(baseURL!, 'Tej');
  const { page, context } = await tej.open(browser, '/profile');
  await page.getByRole('button', { name: 'Add UPI ID' }).click();
  await page.getByLabel('Your name').fill('Tej S');
  await page.getByRole('textbox', { name: 'Your UPI ID' }).fill('wrong');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('This should look like name@bank')).toBeVisible();
  await page.getByRole('textbox', { name: 'Your UPI ID' }).fill('tej@okaxis');
  await page.locator('.sht input[type=file]').setInputFiles('public/icon-512.png');
  await expect(page.getByRole('button', { name: 'Change photo' })).toBeVisible();
  // A failed save keeps what was typed.
  await page.route('**/api/me', r => r.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await expect(page.getByLabel('Your name')).toHaveValue('Tej S');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Tej S' })).toBeVisible();
  expect((await tej.snapshot()).me).toMatchObject({ name: 'Tej S', upi: 'tej@okaxis' });
  // Saving again with a photo already there sends no photo.
  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.getByLabel('Your name').fill('Tej');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Tej', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show a larger QR code' }).click();
  await expect(page.getByRole('dialog').getByRole('img', { name: 'QR code to pay tej@okaxis' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('radio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(async () => (await tej.snapshot()).me.settings.theme).toBe('dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await page.getByRole('switch', { name: /Friends can find me/ }).click();
  await page.getByRole('switch', { name: /Bill links show my UPI ID/ }).click();
  await expect.poll(async () => { const { me } = await tej.snapshot(); return [me.findable, me.linksShowUpi]; }).toEqual([false, false]);
  // Without a connection the switch goes back, and says why.
  await page.route('**/api/me', r => r.abort());
  await page.getByRole('switch', { name: /Friends can find me/ }).click();
  await expect(page.locator('.toast')).toBeVisible();
  await expect(page.getByRole('switch', { name: /Friends can find me/ })).not.toBeChecked();
  await context.close();
});

test('export gives a CSV, and signing out asks first', async ({ browser, baseURL }) => {
  const tej = await person(baseURL!, 'Tej');
  await bill(tej, { title: 'Dinner', total: 90000, people: [tej.id, await guest(tej, 'Ravi')] });
  const { page, context } = await tej.open(browser, '/profile');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export to a spreadsheet' }).click()]);
  expect(await readFile(await file.path(), 'utf8')).toContain('"Dinner"');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'I already have an account' })).toBeVisible();
  expect((await page.request.get('/api/snapshot')).status()).toBe(401);
  await context.close();
});

test('deleting the account explains, asks for the word, and keeps totals for others', async ({ browser, baseURL }) => {
  const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha')];
  await befriend(tej, asha);
  await bill(tej, { title: 'Dinner', total: 90000, people: [tej.id, asha.id] });
  const { page, context } = await tej.open(browser, '/profile');
  await page.getByRole('button', { name: 'Delete account' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Some balances are still open')).toBeVisible();
  await expect(sheet.locator('.li').filter({ hasText: 'Asha' })).toContainText('₹450');
  await expect(sheet.locator('.li').filter({ hasText: 'Asha' })).toContainText('owes you');
  await sheet.getByLabel('Type DELETE to confirm').fill('delete');
  await sheet.getByRole('button', { name: 'Delete my account' }).click();
  await expect(sheet.getByText('Type DELETE in capital letters')).toBeVisible();
  expect((await tej.snapshot()).me.name).toBe('Tej');
  await sheet.getByLabel('Type DELETE to confirm').fill('DELETE');
  await sheet.getByRole('button', { name: 'Delete my account' }).click();
  await expect(page.getByRole('button', { name: 'I already have an account' })).toBeVisible();
  const s = await asha.snapshot();
  expect(s.people.find((p: { id: string }) => p.id === tej.id)).toMatchObject({ name: 'Deleted user', kind: 'deleted' });
  expect(s.balances).toEqual([{ scope: 'direct', from: asha.id, to: tej.id, amount: 45000 }]);
  await context.close();
});

test('a contacts file: add who is on Split, invite the others, then forget it all', async ({ browser, baseURL }) => {
  const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha')];
  const { page, context } = await tej.open(browser, '/contacts');
  const input = page.locator('main input[type=file]');
  await input.setInputFiles(vcf('not a contacts file'));
  await expect(page.getByText('No people were found in this file')).toBeVisible();
  const sent: string[] = [];
  page.on('request', r => { if (r.method() === 'POST') sent.push(r.postData() ?? ''); });
  // A thousand people stay quick: only the first ones are drawn.
  const many = Array.from({ length: 1000 }, (_, i) => card(`Zed ${String(i).padStart(4, '0')}`, `TEL:98${String(76500000 + i)}`)).join('');
  await input.setInputFiles(vcf(many + card('Asha Didi', `EMAIL:${asha.email}`) + card('Bala', 'EMAIL:bala.k@example.org\nTEL:9876543210')));
  await expect(page.getByRole('heading', { name: 'On Split (1)' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Not on Split yet (1001)' })).toBeVisible();
  expect(await page.locator('.li').count()).toBeLessThan(200);
  // Only fingerprints left the phone.
  expect(sent.join()).not.toMatch(/bala|asha|98765/i);
  await page.getByRole('button', { name: 'Add Asha Didi' }).click();
  await expect(page.getByText('Added', { exact: true })).toBeVisible();
  expect((await tej.snapshot()).people.find((p: { id: string }) => p.id === asha.id).friend).toBe(true);

  await page.getByRole('searchbox').fill('bala');
  await expect(page.getByRole('heading', { name: 'Not on Split yet (1)' })).toBeVisible();
  await page.getByRole('button', { name: 'Invite, Bala' }).click();
  const app = page.getByRole('link', { name: /WhatsApp/ });
  await expect(app).toHaveAttribute('href', /^https:\/\/wa\.me\/919876543210\?text=.*invite/);
  await expect(page.getByRole('link', { name: /Email/ })).toHaveAttribute('href', /^mailto:bala\.k%40example\.org\?/);
  await clean(page);
  await page.getByRole('button', { name: /Only add to my friends/ }).click();
  await page.getByRole('button', { name: 'Add friend' }).click();
  await expect(page.getByText('Bala is in your friends')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'On Split (1)' })).toBeVisible();
  await page.getByRole('button', { name: 'Forget' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Forget' }).click();
  await expect(page.getByRole('heading', { name: 'Find friends in your Google contacts' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your friends (2)' })).toBeVisible();
  await context.close();
});

test('add by hand finds someone who is already on Split', async ({ browser, baseURL }) => {
  const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha Rao')];
  const { page, context } = await tej.open(browser, '/contacts');
  await page.getByRole('button', { name: 'Add by hand' }).click();
  await page.getByLabel("Friend's name").fill('Asha');
  await page.getByLabel('Email (optional)').fill(asha.email.toUpperCase());
  await page.getByRole('button', { name: 'Add friend' }).click();
  await expect(page.getByText('Asha Rao uses Split and is in your friends')).toBeVisible();
  expect((await tej.snapshot()).people).toHaveLength(1);
  await context.close();
});

test('alerts: kinds, quiet hours and mutes are saved', async ({ browser, baseURL }) => {
  const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha')];
  await befriend(tej, asha);
  const { page, context } = await tej.open(browser, '/alerts');
  // Quick taps, one after the other: each one has to be kept.
  await page.getByRole('switch', { name: /New bills/ }).click();
  await page.getByRole('switch', { name: /^Payments/ }).click();
  await page.getByRole('switch', { name: /Quiet hours/ }).click();
  const settings = async () => (await tej.snapshot()).me.settings;
  await expect.poll(settings).toMatchObject({ push: { bills: false, payments: false, edits: true, disputes: true, groups: true }, quiet: { from: 1320, to: 420 } });
  await page.getByLabel('From', { exact: true }).fill('07:00');
  await expect(page.getByText('Choose two different times')).toBeVisible();
  await page.getByLabel('From', { exact: true }).fill('23:15');
  await expect.poll(async () => (await settings()).quiet).toEqual({ from: 1395, to: 420 });
  await page.getByRole('button', { name: 'Mute a group or a person' }).click();
  await page.getByRole('dialog').getByRole('checkbox', { name: 'Asha' }).click();
  await expect.poll(async () => (await tej.get('/mutes')).mutes).toEqual([{ kind: 'person', id: asha.id }]);
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Unmute Asha' }).click();
  await expect.poll(async () => (await tej.get('/mutes')).mutes).toEqual([]);
  await context.close();
});

test('the owner adds and removes an email; others cannot open that page', async ({ browser, baseURL }) => {
  const wanted = email('byhand');
  const { page, context } = await (await theOwner(baseURL!)).open(browser, '/access');
  await page.getByLabel('Let someone in by email').fill('nobody');
  await page.getByRole('button', { name: 'Allow this email' }).click();
  await expect(page.getByText('This should look like name@gmail.com')).toBeVisible();
  await page.getByLabel('Let someone in by email').fill(wanted);
  await page.getByRole('button', { name: 'Allow this email' }).click();
  await expect(page.locator('.li').filter({ hasText: wanted })).toContainText('Allowed today');
  await page.getByRole('button', { name: `Remove ${wanted}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('button', { name: `Allow ${wanted}` })).toBeVisible();
  await context.close();
  const other = await (await person(baseURL!, 'Tej')).open(browser, '/access');
  await expect(other.page.getByText('Only for the owner')).toBeVisible();
  await other.context.close();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`Profile and its pages are readable and fit 320 px, ${colorScheme}`, async ({ browser, baseURL }) => {
    const tej = await person(baseURL!, 'Tejaswaroop Ramachandran Venkatasubram', { upi: 'a.very.long.upi.address.indeed@okhdfcbank' });
    const { page, context } = await tej.open(browser, '/profile', { viewport: { width: 320, height: 640 }, colorScheme, reducedMotion: 'reduce' });
    for (const path of ['/profile', '/contacts', '/alerts', '/security']) {
      await page.evaluate(p => { location.hash = p; }, path);
      await page.waitForTimeout(900);
      await fits(page);
      await clean(page);
    }
    await context.close();
  });
}

for (const fails of [1, 4])
  test(`a weak connection while opening is not a sign-out (${fails} failed)`, async ({ browser, baseURL }) => {
    const tej = await person(baseURL!, 'Tej');
    const { page, context } = await tej.open(browser, '/privacy');
    let left = fails;
    await page.route('**/api/snapshot', r => (left-- > 0 ? (left % 2 ? r.abort() : r.fulfill({ status: 500, json: { error: { code: 'server', message: 'x' } } })) : r.continue()));
    await page.goto('/#/contacts');
    await page.evaluate(() => new Promise<void>(done => { const d = indexedDB.deleteDatabase('split'); d.onsuccess = d.onerror = d.onblocked = () => done(); }));
    await page.reload();
    await expect(page.getByRole('button', { name: 'Add by hand' })).toBeVisible({ timeout: 25_000 });
    expect(left).toBeLessThan(0);
    await context.close();
  });
