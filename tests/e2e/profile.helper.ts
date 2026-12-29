import AxeBuilder from '@axe-core/playwright';
import { expect, request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';

/** People made straight through the API, so each journey starts where it matters. Works on the shared and on the built app. */
let n = 0;
const mine: string[] = [];
export const email = (name: string) => { const e = `profile-${name.toLowerCase().replace(/\W/g, '')}-${Date.now().toString(36)}-${process.pid}-${n++}@example.com`; mine.push(e); return e; };
/** Split has room for 100 people. Call after the last test of a file, so its people do not fill the shared app. */
export async function leaveNoOne(base: string) {
  const o = mine.length ? await theOwner(base) : undefined;
  for (const address of mine.splice(0)) await o!.send('post', '/access', { email: address, status: 'refused' });
}
export const uuid = () => crypto.randomUUID();

export class Someone {
  id = '';
  // Each sign-in comes from its own address, as it would in real life. Split allows 60 a minute from one.
  private address = uuid();
  constructor(public api: APIRequestContext, public base: string, public name: string, public email: string) {}
  async send<T = any>(method: 'post' | 'patch' | 'put' | 'delete', path: string, data: object = {}): Promise<T> {
    const r = await this.api[method](`${this.base}/api${path}`, { headers: { origin: new URL(this.base).origin, 'x-forwarded-for': this.address }, data: { changeId: uuid(), ...data } });
    if (!r.ok()) throw new Error(`${method} ${path}: ${r.status()} ${await r.text()}`);
    return r.json() as Promise<T>;
  }
  async get<T = any>(path: string): Promise<T> { const r = await this.api.get(`${this.base}/api${path}`); if (!r.ok()) throw new Error(`${path}: ${r.status()} ${await r.text()}`); return r.json() as Promise<T>; }
  snapshot = () => this.get('/snapshot');
  /** A browser that is already signed in as this person. */
  async open(browser: Browser, path = '/', o: Parameters<Browser['newContext']>[0] = {}): Promise<{ page: Page; context: BrowserContext }> {
    const context = await browser.newContext({ baseURL: this.base, storageState: await this.api.storageState(), ...o });
    const page = await context.newPage();
    await page.goto('/#' + path);
    return { page, context };
  }
}

let owner: Someone | undefined;
export async function theOwner(base: string): Promise<Someone> {
  if (owner) return owner;
  const o = new Someone(await request.newContext(), base, 'Owner', 'owner@example.com');
  const { me } = await o.send('post', '/session', { test: { email: o.email, name: 'Owner' }, device: 'test' });
  o.id = me.personId;
  if (!me.setupDone) await o.send('patch', '/me', { setupDone: true });
  return (owner = o);
}
/** Someone the owner let in, with the first steps done. */
export async function person(base: string, name: string, more: object = {}): Promise<Someone> {
  const p = new Someone(await request.newContext(), base, name, email(name));
  await (await theOwner(base)).send('post', '/access', { email: p.email, status: 'allowed' });
  p.id = (await p.send('post', '/session', { test: { email: p.email, name }, device: 'Chrome on Android' })).me.personId;
  await p.send('patch', '/me', { setupDone: true, ...more });
  return p;
}
export const guest = async (by: Someone, name: string): Promise<string> => (await by.send('post', '/people', { name })).person.id;
/** Both know each other afterwards. */
export async function befriend(a: Someone, b: Someone) { const { code } = await a.send('post', '/invites'); await b.send('post', `/invites/${code}/connect`, { accept: true }); }

/** A bill split equally, in whole paise. */
export async function bill(by: Someone, o: { title: string; total: number; payer?: string; people: string[]; groupId?: string; note?: string }) {
  const each = Math.floor(o.total / o.people.length);
  const shares = Object.fromEntries(o.people.map((p, i) => [p, each + (i < o.total - each * o.people.length ? 1 : 0)]));
  const id = uuid();
  const input = { title: o.title, total: o.total, date: new Date().toISOString().slice(0, 10), category: 'food', note: o.note, groupId: o.groupId ?? null, payers: [{ id: o.payer ?? by.id, amount: o.total }], participants: o.people, method: 'equal', input: {}, shares };
  return (await by.send('post', '/bills', { id, bill: input })).bill as { id: string; version: number; shares: Record<string, number> };
}
export const linkFor = async (by: Someone, billId: string, personId: string): Promise<string> => new URL((await by.send('post', `/bills/${billId}/links`, { personId })).url).hash.slice(1);

export const clean = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => `${n.target} ${n.failureSummary?.split('\n')[1] ?? ''}`).join(' | ')}`)).toEqual([]);
};
export const fits = async (page: Page) => expect(await page.evaluate(() => [...document.querySelectorAll('main, .sht .body')].every(m => m.scrollWidth <= m.clientWidth))).toBe(true);
