import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

/** The page with every component exists only while building: run these against `npm run dev`, not the built app. */
test.beforeEach(async ({ page }) => {
  await page.goto('/#/kit');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  test.skip(!(await page.getByRole('heading', { name: 'Kit' }).isVisible()), 'only in the dev server');
});

test('swipe to confirm goes back after a failed save and can be used again', async ({ page }) => {
  const box = page.locator('.track').first();
  await box.scrollIntoViewIfNeeded();
  const knob = box.locator('.knob');
  const [from, to] = [(await knob.boundingBox())!, (await box.boundingBox())!];
  await page.mouse.move(from.x + 24, from.y + 24);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 20, from.y + 24, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByText('That did not work. Try again').first()).toBeVisible();
  await expect.poll(async () => Math.round((await knob.boundingBox())!.x)).toBe(Math.round(from.x));
  await page.getByRole('button', { name: 'Confirm without swiping' }).first().click();
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
});

test('a sheet keeps focus inside, closes with Escape and Back, and gives focus back', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Open sheet' });
  await opener.focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Goa Trip' });
  await expect(sheet).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await sheet.evaluate(s => s.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(sheet).toBeVisible();
  await page.waitForTimeout(400);
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/#\/kit$/);
});

test('a dialog waits for the save and stays open when it fails', async ({ page }) => {
  await page.getByRole('button', { name: 'Open dialog' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete this bill?' });
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Could not delete it. Try again');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog).toHaveCount(0);
});

test('arrow keys move between choices and days', async ({ page }) => {
  await page.getByRole('radio', { name: 'UPI' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('radio', { name: 'Cash' })).toBeChecked();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('radio', { name: 'UPI' })).toBeChecked();
  await page.getByRole('button', { name: 'Open date' }).click();
  const day = page.getByRole('button', { name: 'Sunday, 20 December 2026' }).or(page.getByRole('button', { name: /Sunday.* 20 December 2026/ }));
  await expect(day.first()).toHaveAttribute('aria-pressed', 'true');
  await day.first().focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('[data-d="2026-12-19"]')).toBeFocused();
});

test('a row swipes open, and More offers the same', async ({ page }) => {
  const row = page.locator('.swipe').first();
  await row.scrollIntoViewIfNeeded();
  const b = (await row.boundingBox())!;
  await page.mouse.move(b.x + 200, b.y + 30);
  await page.mouse.down();
  await page.mouse.move(b.x + 40, b.y + 30, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator('.toast')).toHaveCount(0);
  await row.getByRole('button', { name: 'Remind' }).click();
  await expect(page.getByText('Reminded')).toBeVisible();
  await page.getByRole('button', { name: 'More for Meera Iyer' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Settle' }).click();
  await expect(page.locator('.toast')).toHaveCount(1);
  await expect(page.locator('.toast')).toHaveText('Settle');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`everything passes the contrast and naming checks, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(600);
    const check = async () => {
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      expect.soft(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target + ' ' + n.failureSummary?.slice(0, 160)).join(' | ')}`)).toEqual([]);
    };
    await check();
    for (const o of ['sheet', 'dialog', 'date', 'conflict']) {
      await page.getByRole('button', { name: `Open ${o}` }).click();
      await page.waitForTimeout(500);
      await check();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });
}

test('everything you can touch is at least 48 px', async ({ page }) => {
  await page.getByRole('button', { name: 'Open date' }).click();
  await page.waitForTimeout(500);
  const small = await page.evaluate(() => [...document.querySelectorAll('button, a, [role=radio], [role=tab]')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.width < 47.9 || r.height < 47.9); }).map(e => `${e.className} ${e.textContent}`));
  expect(small).toEqual([]);
});
