import { expect, test, type Page } from '@playwright/test';
import { befriend, bill, group, guest, leaveNoOne, user } from './groups.helper';

test.afterEach(({ browser }) => leaveNoOne(browser));
const FAST = { timeout: 5000 };
/** The page on top. The one it replaces stays for a moment while it slides away. */
const top = (p: Page) => p.locator('main:not([inert])');

test('a group on two phones: made, joined, and always the same balances', async ({ browser }) => {
  test.setTimeout(120_000);
  const tej = await user(browser, 'Tej');
  const asha = await user(browser, 'Asha');
  await befriend(tej, asha);

  // Tej makes the group. Save stays off until it is ready, and says what is missing.
  const t = tej.page;
  await t.goto('/#/');
  await expect(t.getByRole('heading', { name: 'Start here' })).toBeVisible();
  await t.getByRole('group', { name: 'Shortcuts' }).getByRole('button', { name: 'New group' }).click();
  const create = t.getByRole('button', { name: 'Create group' });
  await expect(create).toBeDisabled();
  await expect(t.getByText('Still needed: a name and at least one other person')).toBeVisible();
  await t.getByLabel('Group name').fill('Goa trip');
  await expect(t.getByText('Still needed: at least one other person')).toBeVisible();
  await t.getByRole('button', { name: 'Party / Event' }).click();
  await t.getByRole('checkbox', { name: /Asha/ }).check();
  await t.getByRole('button', { name: 'Add someone new' }).click();
  await t.getByLabel("Friend's name").fill('Ravi');
  await t.getByRole('dialog').getByRole('button', { name: 'Add friend' }).click();
  await expect(t.getByRole('checkbox', { name: /Ravi/ })).toBeChecked();
  await create.click();
  await expect(t.getByRole('heading', { level: 1, name: 'Goa trip' })).toBeVisible();
  await t.getByRole('tab', { name: 'Members' }).click();
  await expect(t.getByRole('button', { name: /Asha.*Invited/ })).toBeVisible();
  await expect(t.getByRole('button', { name: /You.*Owner.*Active/ })).toBeVisible();

  // Asha sees the invitation on Home and joins.
  const a = asha.page;
  await a.goto('/#/');
  await a.getByRole('button', { name: /Tej invited you to Goa trip/ }).click();
  await a.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(a.getByText('Join this group?')).toBeHidden();
  await expect(t.getByRole('button', { name: /Asha.*Active/ })).toBeVisible(FAST);

  // A bill Tej adds appears on Asha's open Home.
  await a.goBack();
  await expect(a.getByText('You are all settled up')).toBeVisible();
  const { groups, people } = await tej.snap();
  const [g] = groups;
  const ravi = people.find(p => p.name === 'Ravi')!.id;
  const all = [tej.id, asha.id, ravi];
  await bill(tej, 'Beach dinner', 300000, all, { groupId: g.id });
  await expect(a.getByText('In total, you owe')).toBeVisible(FAST);
  await expect(top(a).locator('.hero .big')).toHaveText('₹1,000');
  await expect(a.getByRole('button', { name: /Beach dinner.*Your share ₹1,000/ })).toBeVisible();

  // And the next one on her open group page.
  await a.locator('.gcard').click();
  await expect(top(a).locator('.hero .big')).toHaveText('₹1,000');
  await bill(tej, 'Boat ride', 60000, all, { groupId: g.id, category: 'travel' });
  await expect(a.getByRole('button', { name: /Boat ride/ })).toBeVisible(FAST);
  await expect(top(a).locator('.hero .big')).toHaveText('₹1,200');

  // Both phones say the same, on every page.
  await a.getByRole('tab', { name: 'Members' }).click();
  await expect(a.getByRole('button', { name: /You.*You owe ₹1,200/ })).toBeVisible();
  for (const x of [a, t]) {
    await expect(x.getByRole('button', { name: /(Tej|You).*(Gets|You get) back ₹2,400/ })).toBeVisible(FAST);
    await expect(x.getByRole('button', { name: /Ravi.*Owes ₹1,200/ })).toBeVisible();
    await x.getByRole('tab', { name: 'Spending' }).click();
    await expect(x.getByText('₹3,600', { exact: true })).toBeVisible();
    await expect(x.getByRole('listitem').filter({ hasText: 'Food' })).toContainText('83%');
  }
  await t.goto('/#/person/' + asha.id);
  await expect(top(t).locator('.hero')).toContainText('Owes you₹1,200');
  await a.goto('/#/person/' + tej.id);
  await expect(top(a).locator('.hero')).toContainText('You owe₹1,200');

  // Asha cannot leave while she owes, and is told why before trying. The server agrees.
  await a.goto('/#/group/' + g.id);
  await expect(top(a).getByRole('heading', { level: 1, name: 'Goa trip' })).toBeVisible();
  await top(a).getByRole('button', { name: 'More', exact: true }).click();
  await a.getByRole('button', { name: /Leave group/ }).click();
  const no = a.getByRole('dialog', { name: 'You cannot leave yet' });
  await expect(no).toContainText('You owe ₹1,200 in this group.');
  await expect(no.getByRole('button', { name: 'Settle up' })).toBeVisible();
  expect(await asha.status('POST', `/groups/${g.id}/leave`)).toBe(422);
  await a.keyboard.press('Escape');
  await expect(no).toBeHidden();
});

test('the owner edits, archives, deletes and restores a group', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  const id = await group(tej, 'Flat 4B', [await guest(tej, 'Meera')], { type: 'home' });
  const { page } = tej;
  const menu = async (item: RegExp) => { await top(page).getByRole('button', { name: 'More', exact: true }).click(); await page.getByRole('button', { name: item }).click(); };
  await page.goto('/#/group/' + id);

  // Someone else renames it while the form is open: both versions are shown.
  await menu(/Edit group/);
  await page.getByLabel('Group name').fill('Flat 4B, Indiranagar');
  await tej.call('PATCH', '/groups/' + id, { version: (await tej.snap()).groups[0].version, name: 'Our flat' });
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('dialog', { name: 'This was changed' })).toContainText('Our flat');
  await page.getByRole('button', { name: 'Keep mine' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Flat 4B, Indiranagar' })).toBeVisible();

  await menu(/Archive group/);
  await page.getByRole('dialog', { name: 'Archive Flat' }).getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByText('This group is archived')).toBeVisible();
  await page.getByRole('button', { name: 'Bring back' }).click();
  await expect(page.getByText('This group is archived')).toBeHidden();

  // The owner has to hand the group over before leaving.
  await menu(/Leave group/);
  await expect(page.getByRole('dialog', { name: 'You cannot leave yet' })).toContainText('Make someone else the owner first');
  await page.getByRole('button', { name: 'Choose a new owner' }).click();
  await expect(page.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true');

  await menu(/Delete group/);
  await page.getByRole('dialog', { name: 'Delete Flat' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/#\/splits$/);
  await page.getByRole('button', { name: 'Deleted (1)' }).click();
  await page.getByRole('button', { name: 'Restore Flat 4B, Indiranagar' }).click();
  await expect(page.getByRole('button', { name: /Flat 4B, Indiranagar.*2 members/ })).toBeVisible();
});

test('a person: where the balance comes from, rename, invite, block', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  const asha = await user(browser, 'Asha');
  await befriend(tej, asha);
  const g = await group(tej, 'Office lunch', [asha.id]);
  await bill(tej, 'Lunch', 80000, [tej.id, asha.id], { groupId: g });
  await bill(asha, 'Movie tickets', 100000, [tej.id, asha.id], { category: 'fun' });
  const { page } = tej;
  await page.goto('/#/person/' + asha.id);
  // Opposite directions both stay visible, and the total is the difference.
  await expect(top(page).locator('.hero')).toContainText('You owe₹100');
  const from = page.locator('section').filter({ hasText: 'Where it comes from' });
  await expect(from).toContainText('Direct');
  await expect(from).toContainText('₹500you owe');
  await expect(from).toContainText('₹400owes you');
  await expect(page.getByRole('button', { name: /Movie tickets.*Asha paid.*Direct/ })).toBeVisible();

  await top(page).getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: /^Block/ }).click();
  await expect(page.getByRole('dialog', { name: 'Block Asha?' })).toContainText('Old balances stay');
  await page.getByRole('dialog', { name: 'Block Asha?' }).getByRole('button', { name: 'Block' }).click();
  await expect(page.getByText('You blocked this person')).toBeVisible();
  await expect(top(page).locator('.hero')).toContainText('You owe₹100');
  await page.getByRole('button', { name: 'Unblock' }).click();
  await page.getByRole('dialog', { name: 'Unblock Asha?' }).getByRole('button', { name: 'Unblock' }).click();
  await expect(page.getByText('You blocked this person')).toBeHidden();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  const ravi = await guest(tej, 'Ravi');
  await page.goto('/#/person/' + ravi);
  await expect(top(page).getByRole('heading', { level: 1, name: 'Ravi' })).toBeVisible();
  await top(page).getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: /^Rename/ }).click();
  await page.getByLabel('Name', { exact: true }).fill('Ravi Kumar');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Ravi Kumar' })).toBeVisible();
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(page.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=.*invite/);
  await expect(page.getByRole('link', { name: 'Email' })).toHaveAttribute('href', /^mailto:/);
});

test('Simplify: only the owner applies it, nobody\'s total changes, and it can be undone', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  const asha = await user(browser, 'Asha');
  await befriend(tej, asha);
  const [meera, ravi] = [await guest(tej, 'Meera'), await guest(tej, 'Ravi')];
  const all = [tej.id, asha.id, meera, ravi];
  const g = await group(tej, 'Goa trip', all.slice(1));
  await bill(tej, 'Dinner', 200000, all, { groupId: g });
  await bill(tej, 'Cab', 80000, all, { groupId: g, payers: [{ id: meera, amount: 80000 }] });
  await bill(asha, 'Tea', 40000, all, { groupId: g });
  const path = `/#/group/${g}/simplify`;
  const [t, a] = [tej.page, asha.page];
  await t.goto(path);
  const before = (await tej.snap()).groups[0].owes.length;
  await expect(t.getByText(`instead of ${before}`)).toBeVisible();
  const stands = () => t.locator('section').filter({ hasText: 'Where everyone stands' }).locator('.lst').innerText();
  const were = await stands();
  await expect(t.getByRole('button', { name: 'Settle with Asha' })).toBeVisible();

  // Asha may look, but not choose.
  await a.goto(path);
  await expect(a.getByText('Only Tej can use this plan')).toBeVisible();
  await expect(a.getByRole('button', { name: 'Use the simpler plan' })).toHaveCount(0);

  // A bill arrives while the question is open, so the old plan is refused and the new one is shown.
  await t.route('**/api/groups/*/simplify', r => (r.request().method() === 'POST' ? r.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'The balances changed' } } }) : r.fallback()));
  await t.getByRole('button', { name: 'Use the simpler plan' }).click();
  await t.getByRole('button', { name: 'Use it' }).click();
  await expect(t.getByText('The balances just changed')).toBeVisible();
  await t.unroute('**/api/groups/*/simplify');

  await t.getByRole('button', { name: 'Use the simpler plan' }).click();
  await t.getByRole('button', { name: 'Use it' }).click();
  await expect(t.getByText('A simpler plan is in use')).toBeVisible();
  await expect(t.getByText('already as few payments as possible')).toBeVisible();
  expect(await stands()).toBe(were);
  await expect(a.getByText('A simpler plan is in use')).toBeVisible(FAST);
  await expect(a.getByRole('button', { name: 'Undo' })).toHaveCount(0);

  await t.getByRole('button', { name: 'Undo' }).click();
  await t.getByRole('dialog', { name: /Go back/ }).getByRole('button', { name: 'Undo' }).click();
  await expect(t.getByText('A simpler plan is in use')).toBeHidden();
  await expect(t.getByText(`instead of ${before}`)).toBeVisible();
  expect(await stands()).toBe(were);
});

test('a lost answer keeps what was typed and never makes two groups, and pages open offline', async ({ browser }) => {
  const tej = await user(browser, 'Tej');
  await guest(tej, 'Meera');
  const { page } = tej;
  await page.goto('/#/new-group');
  await page.getByLabel('Group name').fill('Flat 4B');
  await page.getByRole('checkbox', { name: /Meera/ }).check();
  // The server saves it, but the answer never arrives.
  let lost = false;
  await page.route('**/api/groups', async r => { if (lost) return r.continue(); lost = true; await r.fetch(); await r.abort(); });
  await page.getByRole('button', { name: 'Create group' }).click();
  await expect(page.getByRole('alert')).toContainText('not sure it saved');
  await expect(page.getByLabel('Group name')).toHaveValue('Flat 4B');
  await page.getByRole('button', { name: 'Create group' }).click();
  await expect(top(page).getByRole('heading', { level: 1, name: 'Flat 4B' })).toBeVisible();
  const { groups, people } = await tej.snap();
  expect(groups).toHaveLength(1);

  await bill(tej, 'Wi-Fi', 100000, [tej.id, people[0].id], { groupId: groups[0].id });
  await expect(page.getByRole('button', { name: /Wi-Fi/ })).toBeVisible(FAST);
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(top(page).getByRole('heading', { level: 1, name: 'Tej' })).toBeVisible();
  await page.context().setOffline(true);
  await page.locator('.gcard').click();
  await expect(top(page).getByRole('button', { name: /Wi-Fi/ })).toBeVisible();
  await expect(page.getByText("You're offline. Showing saved balances")).toBeVisible();
});
