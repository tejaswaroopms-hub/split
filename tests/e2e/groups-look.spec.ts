import { expect, test } from '@playwright/test';
import { today } from '../../shared/money/format';
import { befriend, bill, clean, fits, group, guest, leaveNoOne, newId, user, type User } from './groups.helper';

/** Every screen of this area with long names and large amounts, in both themes and two widths. SPLIT_SHOTS=folder keeps pictures. */
const shots = process.env.SPLIT_SHOTS;
const BIG = 999_999_900;

test.afterEach(({ browser }) => leaveNoOne(browser));

async function busyLife(tej: User, asha: User) {
  await befriend(tej, asha);
  const long = await guest(tej, 'Venkatanarasimharajuvaripeta S');
  const [ravi, meera] = [await guest(tej, 'Ravi'), await guest(tej, 'Meera Krishnan')];
  const goa = await group(tej, 'Goa trip with everyone from the old college hostel', [asha.id, long, ravi, meera], { about: 'Four days in December, by train and then scooters' });
  await group(tej, 'Flat 4B', [meera], { type: 'home' });
  const asked = await group(asha, 'Asha turns 30', [tej.id], { type: 'party' });
  const old = await group(tej, 'Office lunch', [ravi], { type: 'work' });
  await tej.call('POST', `/groups/${old}/archive`);
  const gone = await group(tej, 'Old plan', [ravi]);
  await tej.call('POST', `/groups/${gone}/delete`);
  const all = [tej.id, asha.id, long, ravi, meera];
  await bill(tej, 'Villa for four nights near Anjuna beach', BIG, all, { groupId: goa, category: 'travel' });
  await bill(tej, 'Last month', 240000, all, { groupId: goa, category: 'fuel', date: new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10) });
  await bill(asha, 'Fish thali', 185050, all, { groupId: goa });
  await bill(tej, 'Scooters', 120000, all, { groupId: goa, category: 'fuel', payers: [{ id: meera, amount: 70000 }, { id: ravi, amount: 50000 }] });
  await bill(asha, 'Movie tickets', 90000, [tej.id, asha.id], { category: 'fun' });
  const odd = await bill(asha, 'Late night cab', 64000, [tej.id, asha.id], { category: 'cab' });
  await tej.call('POST', `/bills/${odd}/reply`, { reply: 'dispute', text: 'I was not in this cab', version: 1 });
  const pay = (u: User, from: string, to: string, amount: number, scope: string) => u.call('POST', '/payments', { id: newId(), payment: { from, to, amount, method: 'upi', date: today(), allocations: [{ scope, amount }] } });
  await pay(tej, tej.id, asha.id, 20000, 'direct');
  await pay(asha, asha.id, tej.id, 500000, goa);
  return { goa, asked, long };
}

test('every screen is readable and fits, light and dark, 320 and 390 px', async ({ browser }) => {
  test.setTimeout(400_000);
  const tej = await user(browser, 'Tej', { reducedMotion: 'reduce' });
  const asha = await user(browser, 'Asha Shah');
  const { page } = tej;
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Start here' })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/new-user.png` });
  await clean(page);
  const { goa, asked, long } = await busyLife(tej, asha);
  const places: [string, string, RegExp][] = [
    ['home', '', /Recent bills/], ['splits', 'splits', /Waiting for you to join/], ['people', 'splits?tab=people', /Venkata/],
    ['group', 'group/' + goa, /Fish thali/], ['members', `group/${goa}?tab=members`, /Owes ₹/], ['spending', `group/${goa}?tab=spending`, /Spent together/], ['payments', `group/${goa}?tab=payments`, /Payment from Asha/],
    ['invited', 'group/' + asked, /Join this group/], ['new-group', 'new-group', /Still needed/], ['edit-group', `group/${goa}/edit`, /Edit group/],
    ['asha', 'person/' + asha.id, /Where it comes from/], ['guest', 'person/' + long, /Not on Split yet/], ['simplify', `group/${goa}/simplify`, /Where everyone stands/], ['insights', 'insights', /By category/], ['missing', 'group/' + newId(), /Group not found/],
  ];
  for (const colorScheme of ['light', 'dark'] as const)
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      for (const [name, path, text] of places) {
        await page.goto('/#/' + path);
        const main = page.locator('main:not([inert])');
        await expect(main.getByText(text).first(), name).toBeVisible();
        await page.waitForTimeout(450);
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        if (shots) {
          const tall = await main.evaluate(m => m.scrollHeight);
          await page.setViewportSize({ width, height: Math.max(844, tall) });
          await page.screenshot({ path: `${shots}/${name}-${width}-${colorScheme}.png` });
          await page.setViewportSize({ width, height: 844 });
        }
        await test.step(`${name} ${width} ${colorScheme}`, async () => {
          await expect.soft(async () => fits(page)).toPass({ timeout: 3000 });
          if (width === 320) await clean(page);
        });
      }
    }
});
