import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** First use, from Welcome to Home. */
const unique = () => `u${Date.now()}${Math.floor(Math.random() * 1e6)}@example.com`;

/** The owner lets an email in, straight through the API. */
async function allow(page: Page, email: string) {
  const owner = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
  // Each sign-in comes from its own address, as it would in real life. Split allows 60 a minute from one.
  const headers = { origin: test.info().project.use.baseURL!, 'x-forwarded-for': crypto.randomUUID() };
  expect((await owner.request.post('/api/session', { headers, data: { test: { email: 'owner@example.com', name: 'Owner' }, device: 'test' } })).ok()).toBe(true);
  expect((await owner.request.post('/api/access', { headers, data: { changeId: crypto.randomUUID(), email, status: 'allowed' } })).ok()).toBe(true);
  await owner.close();
}
async function signIn(page: Page, email: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('any password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}
const clean = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' | ')}`)).toEqual([]);
};
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => [...document.querySelectorAll('main')].every(m => m.scrollWidth <= m.clientWidth))).toBe(true);

test('Welcome, tour, sign-in and three steps lead to Home', async ({ page }) => {
  const email = unique();
  await allow(page, email);
  await page.goto('/');
  await page.getByRole('button', { name: 'Get started' }).click();
  await expect(page.getByRole('heading', { name: 'Add a bill, split it your way' })).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { name: 'Settle up clearly' })).toBeVisible();
  // The phone's back button goes one slide back.
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Add a bill, split it your way' })).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  // Two slides, then the sign-in screen.
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByLabel('Email')).toHaveAccessibleDescription('Enter your email');
  await expect(page.getByLabel('Password', { exact: true })).toHaveAccessibleDescription(/Enter your password/);

  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'privacy note' }).click();
  await expect(page.getByRole('heading', { name: 'Privacy note' })).toBeVisible();
  await page.goBack();
  // What was typed is still there.
  await expect(page.getByLabel('Email')).toHaveValue(email);
  await signIn(page, email);

  await expect(page.getByRole('heading', { name: 'What should we call you?' })).toBeVisible();
  await page.getByLabel('Your name').fill('');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByLabel('Your name')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Your name')).toHaveAccessibleDescription('Enter your name');
  await page.getByLabel('Your name').fill('Asha Shah');
  await page.locator('input[type=file]').setInputFiles('public/icon-512.png');
  await expect(page.getByRole('button', { name: 'Change photo' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  await page.getByLabel('Your UPI ID').fill('wrong');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('This should look like name@bank')).toBeVisible();
  await page.getByRole('button', { name: 'Skip for now' }).click();

  await page.getByRole('button', { name: 'Add by hand' }).click();
  await page.getByLabel("Friend's name").fill('Ravi');
  await page.getByRole('button', { name: 'Add this friend' }).click();
  await expect(page.getByText('Added by name')).toBeVisible();
  await page.getByRole('button', { name: 'Start using Split' }).click();

  const bar = page.getByRole('navigation', { name: 'Main' });
  await expect(bar.getByRole('button')).toHaveText(['Home', 'Splits', 'Insights', 'Activity', 'Profile']);
  await expect(page.getByRole('button', { name: 'Add bill' }).last()).toBeVisible();
  const me = (await (await page.request.get('/api/snapshot')).json()).me;
  expect(me).toMatchObject({ name: 'Asha Shah', setupDone: true });
  const photo = await page.request.get(me.photo);
  expect(photo.headers()['content-type']).toMatch(/^image\/(webp|jpeg)$/);
  expect((await photo.body()).length).toBeLessThan(29000);
  expect(me.upi).toBeFalsy();
  // Signed in stays signed in.
  await page.reload();
  await expect(bar).toBeVisible();
});

test('someone who is not allowed yet waits', async ({ page }) => {
  await page.goto('/#/start/sign');
  await signIn(page, unique());
  await expect(page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in again' }).click();
  await expect(page.getByRole('heading', { name: 'Log in to Split' })).toBeVisible();
});

test('a link opened before signing in is still there afterwards', async ({ page }) => {
  const email = unique();
  await allow(page, email);
  await page.goto('/#/invite/TESTCODE');
  await page.getByRole('button', { name: 'I already have an account' }).click();
  await expect(page.getByText('This invite no longer works')).toBeVisible();
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: 'What should we call you?' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Start using Split' }).click();
  await expect(page).toHaveURL(/#\/invite\/TESTCODE$/);
});

test('the privacy note opens without signing in and names the contact', async ({ page }) => {
  await page.goto('/#/privacy');
  await expect(page.getByRole('link', { name: 'privacy@example.com' })).toBeVisible();
  await clean(page);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`start screens are readable and fit 320 px, ${colorScheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const path of ['', 'start/tour', 'start/sign', 'privacy']) {
      await page.goto('/#/' + path);
      await expect(page.getByRole('heading', { level: 1 }).last()).toBeVisible();
      await page.waitForTimeout(600);
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      await noSideScroll(page);
      await clean(page);
    }
  });
}

test('Google says how to connect it when it is not set up on this computer', async ({ page }) => {
  await page.goto('/#/start/sign');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page.getByText('Google is not connected yet')).toBeVisible();
  await clean(page);
});
