import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { BillInput, Snapshot } from '../../shared/api';
import { today } from '../../shared/money/format';
import { splitEqually } from '../../shared/money/split';

/** Signs people in through the API, so each journey starts where it matters. */

const origin = () => test.info().project.use.baseURL!;
export const newId = () => crypto.randomUUID();

export interface User { id: string; name: string; page: Page; call: <T = Record<string, never>>(method: string, path: string, body?: object) => Promise<T>; status: (method: string, path: string, body?: object) => Promise<number>; snap: () => Promise<Snapshot> }

async function open(browser: Browser, email: string, name: string, more: object = {}) {
  const context = await browser.newContext({ ...test.info().project.use, baseURL: origin(), ...more });
  const ask = (method: string, path: string, body?: object) => context.request.fetch('/api' + path, { method, headers: { origin: origin() }, ...(method === 'GET' ? {} : { data: { changeId: newId(), ...body } }) });
  const call = async <T>(method: string, path: string, body?: object) => {
    const r = await ask(method, path, body);
    expect(r.ok(), `${method} ${path}: ${r.ok() ? '' : await r.text()}`).toBe(true);
    return r.json() as Promise<T>;
  };
  // Each sign-in comes from its own address, as it would in real life. Split allows 60 a minute from one.
  const signIn = async () => expect((await context.request.post('/api/session', { headers: { origin: origin(), 'x-forwarded-for': newId() }, data: { test: { email, name }, device: 'test' } })).status(), 'sign-in').toBe(200);
  return { context, ask, call, signIn };
}

const made: { email: string; context: BrowserContext }[] = [];
/** Split has room for 100 people. Call after each test, so its people do not fill the shared app. */
export async function leaveNoOne(browser: Browser) {
  const mine = made.splice(0);
  if (!mine.length) return;
  const owner = await open(browser, 'owner@example.com', 'Owner');
  await owner.signIn();
  for (const { email, context } of mine) { await context.close(); await owner.call('POST', '/access', { email, status: 'refused' }); }
  await owner.context.close();
}

/** Someone who has finished the first steps and is signed in, with a page that is still empty. */
export async function user(browser: Browser, name: string, more: object = {}): Promise<User> {
  const email = `groups-${newId().slice(0, 13)}@example.com`;
  const owner = await open(browser, 'owner@example.com', 'Owner');
  await owner.signIn();
  await owner.call('POST', '/access', { email, status: 'allowed' });
  await owner.context.close();
  const { context, ask, call, signIn } = await open(browser, email, name, more);
  made.push({ email, context });
  await signIn();
  const { me } = await call<{ me: { personId: string } }>('PATCH', '/me', { name, setupDone: true });
  return { id: me.personId, name, page: await context.newPage(), call, status: async (m, p, b) => (await ask(m, p, b)).status(), snap: () => call<Snapshot>('GET', '/snapshot') };
}

export async function befriend(a: User, b: User) {
  const { code } = await a.call<{ code: string }>('POST', '/invites');
  await b.call('POST', `/invites/${code}/connect`, { accept: true });
}
export const guest = async (u: User, name: string) => (await u.call<{ person: { id: string } }>('POST', '/people', { name })).person.id;
export const group = async (u: User, name: string, memberIds: string[], more: object = {}) => (await u.call<{ group: { id: string } }>('POST', '/groups', { id: newId(), name, type: 'travel', memberIds, ...more })).group.id;
export async function bill(u: User, title: string, total: number, people: string[], more: Partial<BillInput> = {}) {
  const id = newId();
  const input: BillInput = { title, total, date: today(), category: 'food', groupId: null, payers: [{ id: u.id, amount: total }], participants: people, method: 'equal', input: {}, shares: splitEqually(total, people), ...more };
  await u.call('POST', '/bills', { id, bill: input });
  return id;
}

export const clean = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' | ')}`)).toEqual([]);
};
/** Nothing sticks out at the side, and there is one main heading. */
export const fits = async (page: Page) => {
  expect(await page.evaluate(() => [...document.querySelectorAll('main:not([inert])')].flatMap(m => {
    const wide = m.scrollWidth > m.clientWidth ? ['page scrolls sideways'] : [];
    const edge = m.getBoundingClientRect();
    const out = [...m.querySelectorAll('button, b, small, a')].filter(e => !e.closest('.scroll-x, .sr') && e.getClientRects().length && e.getBoundingClientRect().right > edge.right + 1).map(e => `outside: ${e.textContent}`);
    return [...wide, ...out];
  }))).toEqual([]);
  await expect(page.locator('main:not([inert]) h1')).toHaveCount(1);
};
