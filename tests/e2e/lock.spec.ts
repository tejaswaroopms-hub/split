import { expect, test, type Page } from '@playwright/test';
import { clean, fits, person, leaveNoOne } from './profile.helper';

test.afterAll(({ baseURL }) => leaveNoOne(baseURL!));

const type = async (page: Page, pin: string) => { for (const d of pin) await page.getByRole('button', { name: d, exact: true }).click(); };
/** Leaves the app and comes back after so many seconds. */
const away = (page: Page, seconds: number) => page.evaluate(s => {
  const see = (v: string) => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); };
  see('hidden');
  const now = Date.now.bind(Date);
  Date.now = () => now() + s * 1000;
  see('visible');
}, seconds);
const setPin = async (page: Page, pin = '4071') => {
  await page.getByRole('button', { name: 'Set a PIN' }).click();
  await expect(page.getByText('Choose a 4 digit PIN')).toBeVisible();
  await type(page, pin);
  await expect(page.getByText('Type the same PIN again')).toBeVisible();
  await type(page, pin);
  await expect(page.getByText('The lock is on')).toBeVisible();
};
const locked = (page: Page) => page.getByRole('heading', { name: 'Split is locked' });

test('set a PIN, lock after a minute away, survive a reload', async ({ browser, baseURL }) => {
  const tej = await person(baseURL!, 'Tej');
  const { page, context } = await tej.open(browser, '/security');
  await page.getByRole('button', { name: 'Set a PIN' }).click();
  await type(page, '1111');
  await expect(page.getByText('That is easy to guess')).toBeVisible();
  await type(page, '4071');
  await expect(page.getByText('Type the same PIN again')).toBeVisible();
  await type(page, '4072');
  await expect(page.getByText('Those did not match')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await setPin(page);

  await away(page, 30);
  await expect(locked(page)).toHaveCount(0);
  // Half typed words are still there after the PIN, and hidden before it.
  await page.evaluate(() => { location.hash = '/profile'; });
  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.getByLabel('Your name').fill('Tej half typed');
  await away(page, 61);
  await expect(locked(page)).toBeVisible();
  await expect(page.getByLabel('Your name')).toBeHidden();
  await expect(page.getByText(tej.email)).toBeHidden();
  await clean(page);
  // The page underneath does not hear these keys.
  await page.keyboard.type('4071');
  await expect(locked(page)).toHaveCount(0);
  await expect(page.getByLabel('Your name')).toHaveValue('Tej half typed');

  await page.reload();
  await expect(locked(page)).toBeVisible();
  await expect(page.getByText(tej.email)).toHaveCount(0);
  await type(page, '4071');
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();
  await context.close();
});

test('wrong tries wait longer, also after a reload, and forgetting the PIN signs out', async ({ browser, baseURL }) => {
  const tej = await person(baseURL!, 'Tej');
  const { page, context } = await tej.open(browser, '/security');
  await setPin(page);
  await page.getByRole('button', { name: 'Lock now' }).click();
  await expect(locked(page)).toBeVisible();
  // The message from a moment ago must not cover the keypad.
  await expect(page.locator('.toast')).toBeHidden();
  for (let i = 0; i < 4; i++) {
    await type(page, '9999');
    await expect(i < 3 ? page.getByText(/^Wrong PIN/) : page.locator('.prob', { hasText: 'Too many tries' })).toBeVisible();
    await page.waitForTimeout(300);
  }
  await page.reload();
  await expect(page.locator('.prob', { hasText: 'Too many tries' })).toBeVisible();
  await page.keyboard.type('4071');
  await expect(locked(page)).toBeVisible();
  await page.getByRole('button', { name: 'Forgot PIN' }).click();
  await expect(page.getByRole('heading', { name: 'Forgot your PIN?' })).toBeVisible();
  await clean(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'I already have an account' })).toBeVisible();
  await expect(locked(page)).toHaveCount(0);
  // The lock left with the account, so the next person is not asked for it.
  await page.getByRole('button', { name: 'I already have an account' }).click();
  await page.getByLabel('Email').fill(tej.email);
  await page.getByLabel('Password', { exact: true }).fill('any password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await context.close();
});

test('change the PIN, then turn the lock off with it', async ({ browser, baseURL }) => {
  const tej = await person(baseURL!, 'Tej');
  const { page, context } = await tej.open(browser, '/security', { viewport: { width: 320, height: 640 }, colorScheme: 'dark' });
  await setPin(page);
  await clean(page);
  await page.getByRole('button', { name: 'Change PIN' }).click();
  await type(page, '4071');
  await expect(page.getByText('Choose a 4 digit PIN')).toBeVisible();
  await type(page, '8250');
  await expect(page.getByText('Type the same PIN again')).toBeVisible();
  await type(page, '8250');
  await expect(page.getByText('PIN changed')).toBeVisible();
  await page.getByRole('button', { name: 'Turn off the lock' }).click();
  await type(page, '4071');
  await expect(page.getByText(/Wrong PIN/)).toBeVisible();
  await fits(page);
  await type(page, '8250');
  await expect(page.getByRole('button', { name: 'Set a PIN' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Set a PIN' })).toBeVisible();
  await context.close();
});

test('see devices and sign out the others', async ({ browser, baseURL }) => {
  const tej = await person(baseURL!, 'Tej');
  const post = () => tej.api.post(`${baseURL}/api/session`, { headers: { origin: new URL(baseURL!).origin }, data: { test: { email: tej.email, name: 'Tej' }, device: 'Safari on iPhone' } });
  expect((await post()).ok()).toBe(true);
  const { page, context } = await tej.open(browser, '/security');
  await expect(page.locator('.li').filter({ hasText: 'Safari on iPhone' })).toContainText('This one');
  await page.getByRole('button', { name: 'Sign out Chrome on Android' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('Chrome on Android')).toHaveCount(0);
  expect((await tej.get('/sessions')).sessions).toHaveLength(1);
  await context.close();
});
