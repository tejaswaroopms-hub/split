import { expect, test, type Page } from '@playwright/test';
import { befriend, bill, guest, leaveNoOne, person, uuid } from './profile.helper';

/** What a keyboard or a screen reader needs, and what axe cannot see. */
test.afterAll(({ baseURL }) => leaveNoOne(baseURL!));
const at = (page: Page) => page.evaluate(() => { const e = document.activeElement!; return e === document.body ? 'nowhere' : e.getAttribute('aria-label') ?? e.querySelector('h1, h2')?.textContent ?? e.tagName; });

test('Tab: every control shows its ring and is never behind a bar', async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha')];
  await befriend(tej, asha);
  const goa = uuid();
  const [ravi, meera] = [await guest(tej, 'Ravi'), await guest(tej, 'Meera')];
  await tej.send('post', '/groups', { id: goa, name: 'Goa', type: 'travel', memberIds: [asha.id, ravi, meera] });
  const { id } = await bill(tej, { title: 'Dinner', total: 90000, people: [tej.id, asha.id, ravi], groupId: goa });
  const { page, context } = await tej.open(browser, '/', { viewport: { width: 390, height: 700 } });
  // The splash covers Home for a moment.
  await expect(page.locator('main:not([inert]) h1')).toBeVisible();
  await expect(page.locator('.splash')).toHaveCount(0);
  const bad: string[] = [];
  for (const path of ['/', '/splits', '/add?group=' + goa, `/bill/${id}/edit`, '/new-group', '/group/' + goa, '/profile', '/settle']) {
    await page.evaluate(x => { location.hash = x; }, path);
    await page.waitForTimeout(500);
    await expect(page.locator('.sk')).toHaveCount(0);
    for (let i = 0; i < 26; i++) {
      await page.keyboard.press('Tab');
      await page.waitForTimeout(30);
      const wrong = await page.evaluate(() => {
        const e = document.activeElement as HTMLElement;
        if (e === document.body || e.closest('.tabwrap')) return null;
        const r = (e.closest('.mf, .fld, label') ?? e).getBoundingClientRect();
        // Some part of it must be on top at its middle or near an edge.
        const seen = [0.15, 0.5, 0.85].some(y => { const x = document.elementFromPoint(r.x + r.width / 2, r.y + r.height * y); return !!x && (e.contains(x) || x.contains(e) || !!e.closest('label')?.contains(x)); });
        const name = `${e.getAttribute('aria-label') ?? e.textContent ?? ''}`.slice(0, 40);
        if (!seen) return 'hidden: ' + name;
        const s = getComputedStyle(e);
        // Text boxes show the ring on the box around them.
        const inside = parseFloat(s.outlineOffset) < 0;
        const cut = e.closest('.lst, .swipe, .scroll-x');
        return s.outlineStyle !== 'none' && cut && !inside && e.matches('.li, .li > button, .gcard') ? 'ring cut off: ' + name : null;
      });
      if (wrong) bad.push(`${path} ${wrong}`);
    }
  }
  await context.close();
  expect(bad).toEqual([]);
});

test('The place on the page is kept when the control that was used goes away', async ({ browser, baseURL }) => {
  const [tej, asha] = [await person(baseURL!, 'Tej'), await person(baseURL!, 'Asha')];
  await befriend(tej, asha);
  await bill(asha, { title: 'Dinner', total: 90000, people: [tej.id, asha.id] });
  await bill(asha, { title: 'Lunch', total: 50000, people: [tej.id, asha.id] });
  const pay = uuid();
  await bill(tej, { title: 'Cab', total: 200000, people: [tej.id, asha.id] });
  await asha.send('post', '/payments', { id: pay, payment: { from: asha.id, to: tej.id, amount: 1000, method: 'cash', date: '2026-12-02', allocations: [{ scope: 'direct', amount: 1000 }] } });
  const { page, context } = await tej.open(browser, '/activity');
  await page.getByRole('button', { name: 'Accept Lunch' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Accept Lunch' })).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(await at(page)).toBe('Needs action');
  await page.evaluate(x => { location.hash = x; }, '/payment/' + pay);
  await page.getByRole('button', { name: 'Confirm ₹10' }).press('Enter');
  await expect(page.getByText('Did you get this money?')).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(await at(page)).not.toBe('nowhere');
  await page.evaluate(() => { location.hash = '/settle'; });
  await page.getByRole('main').getByRole('button', { name: /Asha/ }).press('Enter');
  await expect(page.getByText('What is it for?')).toBeVisible();
  await page.waitForTimeout(200);
  expect(await at(page)).not.toBe('nowhere');
  // A tap on an empty place is not a loss, so nothing takes the focus back.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.waitForTimeout(200);
  expect(await at(page)).toBe('nowhere');
  await context.close();
});

test('The first screens have their own titles, and start at the top', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Welcome · Split');
  await page.getByRole('button', { name: 'Get started' }).press('Enter');
  await expect(page).toHaveTitle('What Split does · Split');
  await expect(page.locator('main')).toBeFocused();
  await page.getByRole('button', { name: 'Skip' }).press('Enter');
  await expect(page).toHaveTitle('Sign in · Split');
  await expect(page.locator('main')).toBeFocused();
});
