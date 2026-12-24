import { expect, test } from '@playwright/test';
import { bill, befriend, group, guest, user } from './groups.helper';

const FAST = { timeout: 5000 };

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
  await expect(a.locator('main:not([inert]) .hero .big')).toHaveText('₹1,000');
  await expect(a.getByRole('button', { name: /Beach dinner.*Your share ₹1,000/ })).toBeVisible();

  // And the next one on her open group page.
  await a.locator('.gcard').click();
  await expect(a.locator('main:not([inert]) .hero .big')).toHaveText('₹1,000');
  await bill(tej, 'Boat ride', 60000, all, { groupId: g.id, category: 'travel' });
  await expect(a.getByRole('button', { name: /Boat ride/ })).toBeVisible(FAST);
  await expect(a.locator('main:not([inert]) .hero .big')).toHaveText('₹1,200');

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
  await expect(t.locator('main:not([inert]) .hero')).toContainText('Owes you₹1,200');
  await a.goto('/#/person/' + tej.id);
  await expect(a.locator('main:not([inert]) .hero')).toContainText('You owe₹1,200');

  // Asha cannot leave while she owes, and is told why before trying. The server agrees.
  await a.goto('/#/group/' + g.id);
  await a.getByRole('button', { name: 'More', exact: true }).click();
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
  const menu = async (item: RegExp) => { await page.getByRole('button', { name: 'More', exact: true }).click(); await page.getByRole('button', { name: item }).click(); };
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
  await expect(page.locator('main:not([inert]) .hero')).toContainText('You owe₹100');
  const from = page.locator('section').filter({ hasText: 'Where it comes from' });
  await expect(from).toContainText('Direct');
  await expect(from).toContainText('₹500you owe');
  await expect(from).toContainText('₹400owes you');
  await expect(page.getByRole('button', { name: /Movie tickets.*Asha paid.*Direct/ })).toBeVisible();

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: /^Block/ }).click();
  await expect(page.getByRole('dialog', { name: 'Block Asha?' })).toContainText('Old balances stay');
  await page.getByRole('dialog', { name: 'Block Asha?' }).getByRole('button', { name: 'Block' }).click();
  await expect(page.getByText('You blocked this person')).toBeVisible();
  await expect(page.locator('main:not([inert]) .hero')).toContainText('You owe₹100');
  await page.getByRole('button', { name: 'Unblock' }).click();
  await page.getByRole('dialog', { name: 'Unblock Asha?' }).getByRole('button', { name: 'Unblock' }).click();
  await expect(page.getByText('You blocked this person')).toBeHidden();

  const ravi = await guest(tej, 'Ravi');
  await page.goto('/#/person/' + ravi);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: /^Rename/ }).click();
  await page.getByLabel('Name', { exact: true }).fill('Ravi Kumar');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Ravi Kumar' })).toBeVisible();
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(page.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=.*invite/);
  await expect(page.getByRole('link', { name: 'Email' })).toHaveAttribute('href', /^mailto:/);
});
