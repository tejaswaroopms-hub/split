import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { befriend, bill, clean, fits, group, guest, newId, leaveNoOne, user } from './groups.helper';

test.afterEach(({ browser }) => leaveNoOne(browser));

/** Bill and payment screens with long names and the largest amounts: they fit, and pass the accessibility checks. Set SPLIT_SHOTS to a folder to keep pictures. */
const folder = process.env.SPLIT_SHOTS;
const main = (page: Page) => page.locator('main:not([inert])');
/** An amount box selects its text a moment after it is tapped, so typing replaces it. */
const type = async (box: Locator, value: string) => { await box.click(); await box.page().waitForTimeout(60); await box.fill(value); };

for (const colorScheme of ['light', 'dark'] as const) {
  test(`bill and payment screens fit and are readable, ${colorScheme}`, async ({ browser }) => {
    test.setTimeout(240_000);
    if (folder) mkdirSync(folder, { recursive: true });
    const more = { colorScheme, reducedMotion: 'reduce' };
    const [tej, asha] = [await user(browser, 'Tejaswaroop Muralidharan', more), await user(browser, 'Asha Shah')];
    await befriend(tej, asha);
    await tej.call('PATCH', '/me', { settings: { theme: colorScheme } });
    await asha.call('PATCH', '/me', { upi: 'asha.shah.long.address@okhdfcbank' });
    const [ravi, long] = [await guest(tej, 'Ravi'), await guest(tej, 'Venkatanarasimharajuvaripeta Subramaniam')];
    const goa = await group(tej, 'Goa Trip with the whole office team 2026', [asha.id, ravi, long]);
    await asha.call('POST', `/groups/${goa}/join`);
    const all = [tej.id, asha.id, ravi, long];
    const big = await bill(tej, 'Villa near Anjuna beach for five nights', 999999900, all, { groupId: goa, note: 'Paid in two parts. The deposit comes back in January.', category: 'travel' });
    await asha.call('POST', `/bills/${big}/reply`, { reply: 'dispute', text: 'I stayed only two nights', version: 1 });
    const mine = await bill(asha, 'Dinner at Toit', 240050, [asha.id, tej.id]);
    await tej.call('POST', `/bills/${mine}/reply`, { reply: 'accept', version: 1 });
    const shares = { [asha.id]: 60000, [tej.id]: 180050 };
    await asha.call('PUT', `/bills/${mine}`, { version: 1, reason: 'Tej had more', bill: { title: 'Dinner at Toit', total: 240050, date: '2026-12-20', category: 'food', groupId: null, payers: [{ id: asha.id, amount: 240050 }], participants: [asha.id, tej.id], method: 'exact', input: { exact: shares, manual: true }, shares } });
    await bill(asha, 'Scooter', 90000, all, { groupId: goa });
    const pay = async (u: typeof tej, from: string, to: string, amount: number, scope: string) => { const id = newId(); await u.call('POST', '/payments', { id, payment: { from, to, amount, method: 'upi', date: '2026-12-22', note: 'For dinner', allocations: [{ scope, amount }] } }); return id; };
    const sent = await pay(tej, tej.id, asha.id, 50000, 'direct');
    const flat = await group(tej, 'Flat 402', [asha.id]);
    await bill(tej, 'Wi-Fi', 118000, [tej.id, asha.id], { groupId: flat, category: 'wifi' });
    const got = await pay(asha, asha.id, tej.id, 59000, flat);
    const crowd = [];
    for (let i = 0; i < 40; i++) crowd.push(await guest(tej, `Guest ${i} Kumar`));
    const wedding = await group(tej, 'Wedding', crowd);
    const { page } = tej;
    const look = async (name: string, path: string, ready: () => Promise<unknown>, act?: () => Promise<unknown>) => {
      await page.goto('/#' + path);
      await page.reload();
      await ready();
      await act?.();
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForTimeout(350);
        if (folder) {
          // The page scrolls inside the window, so make the window as tall as the page.
          const tall = await main(page).evaluate(m => m.scrollHeight);
          const over = await page.getByRole('dialog').count();
          if (!over) await page.setViewportSize({ width, height: Math.max(800, tall + 40) });
          await page.waitForTimeout(150);
          await page.screenshot({ path: `${folder}/${name}-${width}-${colorScheme}.png` });
          await page.setViewportSize({ width, height: 800 });
        }
        await fits(page);
      }
      await clean(page);
    };
    const seen = (text: string | RegExp) => () => expect(main(page).getByText(text).first()).toBeVisible();
    const sheet = () => expect(page.getByRole('dialog')).toBeVisible();
    await look('add', `/add?group=${goa}`, seen('Who shares it?'), async () => {
      await type(main(page).getByLabel('Amount in rupees'), '9999999');
      await main(page).getByLabel('What was it for?').fill('Flight tickets');
      await main(page).getByRole('button', { name: 'Several people paid' }).click();
      await main(page).getByRole('group', { name: 'Who paid' }).getByRole('button', { name: 'Asha' }).click();
      await type(main(page).getByLabel('Share for Ravi'), '100');
    });
    await look('add-category', `/add?person=${asha.id}`, seen('Who shares it?'), async () => { await main(page).getByRole('button', { name: /^Category/ }).click(); await sheet(); });
    await look('add-people', `/add?person=${asha.id}`, seen('Who shares it?'), async () => { await main(page).getByRole('button', { name: 'Someone else' }).first().click(); await page.getByRole('searchbox').fill('Ra'); });
    await look('edit', `/bill/${big}/edit`, seen('Who shares it?'), async () => {
      await type(main(page).getByLabel('Share for Ravi'), '100');
      await main(page).getByRole('button', { name: 'Check the change' }).click();
      await sheet();
    });
    await look('bill', `/bill/${big}`, seen('Asha Shah disputed their share'));
    await look('bill-check', `/bill/${mine}`, seen('Please check this bill again'));
    await look('bill-history', `/bill/${mine}?tab=history`, seen('Asha Shah changed this bill'));
    await look('bill-talk', `/bill/${big}?tab=talk`, seen('Write a comment'));
    await look('bill-dispute', `/bill/${mine}`, seen('Please check this bill again'), async () => { await main(page).getByRole('button', { name: 'Dispute' }).click(); await sheet(); });
    await look('settle-who', '/settle', seen('Who is it with?'));
    await look('settle', `/settle?person=${asha.id}`, seen('What is it for?'), async () => { if (await main(page).getByRole('button', { name: 'Show QR code' }).count()) await main(page).getByRole('button', { name: 'Show QR code' }).click(); });
    await look('settle-big', `/settle?person=${long}`, seen('What is it for?'));
    await look('payment', `/payment/${sent}`, seen('Waiting for Asha to confirm'));
    await look('payment-confirm', `/payment/${got}`, seen('Did you get this money?'));
    await look('add-many', `/add?group=${wedding}`, seen('41 people share this bill'), async () => { await type(main(page).getByLabel('Amount in rupees'), '50000'); });
  });
}
