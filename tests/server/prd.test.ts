import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { BillInput, Snapshot } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { FUNCTION, OUTPUT } from '../../scripts/output';
import { startApp, type App } from './helpers';

/** Clauses of the product requirements that no other test proved. A failing test here is a gap in the app, not in the test. */

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let owner: User, tej: User, asha: User, meera: User;

const input = (payer: string, who: string[], total: number, groupId: string | null = null): BillInput => ({
  title: 'Dinner', total, date: '2026-12-01', category: 'food', groupId, payers: [{ id: payer, amount: total }], participants: who, method: 'equal', input: {}, shares: splitEqually(total, who),
});
const events = async (name: string) => (await app.db.q('select data from app_events where name = $1 order by id', [name])).map(r => r.data as Record<string, unknown>);

beforeAll(async () => {
  app = await startApp();
  [owner, tej, asha, meera] = [await app.user('Owner'), await app.user('Tej'), await app.user('Asha'), await app.user('Meera')];
  const all = [tej, asha, meera].map(u => u.id);
  await app.db.q('insert into contacts (owner_id, person_id) select a, b from unnest($1::uuid[]) a, unnest($1::uuid[]) b where a <> b', [all]);
});

it('A4: a second phone shows the same bills, groups and balances', async () => {
  const group = uuid();
  await tej.post('/groups', { id: group, name: 'Flat', type: 'home', memberIds: [asha.id] });
  await tej.post('/bills', { id: uuid(), bill: input(tej.id, [tej.id, asha.id], 10001, group) });
  await tej.post('/bills', { id: uuid(), bill: input(tej.id, [tej.id, asha.id], 5000) });
  const second = await app.user('Tej');
  const pick = ({ groups, balances, recentBills, people }: Snapshot) => ({ groups, balances, recentBills, people });
  const here = pick(await tej.get('/snapshot'));
  expect(here.balances).toHaveLength(2);
  expect(pick(await second.get('/snapshot'))).toEqual(here);
});

it('F5: someone who is blocked cannot add you to a direct bill, a group bill or a group, and old balances stay', async () => {
  const group = uuid();
  await tej.post('/groups', { id: group, name: 'Trip', type: 'travel', memberIds: [asha.id, meera.id] });
  await asha.post(`/groups/${group}/join`);
  await meera.post(`/groups/${group}/join`);
  await meera.post('/bills', { id: uuid(), bill: input(meera.id, [meera.id, asha.id], 2000) });
  const between = async () => ((await asha.get('/snapshot')) as Snapshot).balances.filter(b => [b.from, b.to].includes(meera.id));
  const before = await between();
  await asha.post(`/people/${meera.id}/block`, { on: true });
  for (const g of [null, group]) expect(await meera.fails('POST', '/bills', { id: uuid(), bill: input(meera.id, [meera.id, asha.id], 1000, g) })).toMatchObject({ status: 403 });
  expect(await meera.fails('POST', '/groups', { id: uuid(), name: 'X', type: 'other', memberIds: [asha.id] })).toMatchObject({ status: 403 });
  expect(before).toHaveLength(1);
  expect(await between()).toEqual(before);
  await asha.post(`/people/${meera.id}/block`, { on: false });
});

it('L4: the person who acted gets no Activity item for a bill, an edit, a dispute or a payment', async () => {
  const mine = async (u: User, id: string) => (await app.db.one('select count(*) n from activity where person_id = $1 and by_person = $1 and (bill_id = $2 or payment_id = $2)', [u.id, id]))!.n;
  const id = uuid();
  await tej.post('/bills', { id, bill: input(tej.id, [tej.id, asha.id], 3000) });
  await tej.put('/bills/' + id, { version: 1, reason: 'More', bill: input(tej.id, [tej.id, asha.id], 4000) });
  await asha.post(`/bills/${id}/reply`, { reply: 'dispute', text: 'No', version: 2 });
  await asha.post(`/bills/${id}/reply`, { reply: 'accept', version: 2 });
  const pay = uuid();
  await asha.post('/payments', { id: pay, payment: { from: asha.id, to: tej.id, amount: 100, method: 'cash', date: '2026-12-02', allocations: [{ scope: 'direct', amount: 100 }] } });
  expect([await mine(tej, id), await mine(asha, id), await mine(asha, pay)]).toEqual([0, 0, 0]);
  const told = async (u: User) => (await app.db.q('select kind from activity where person_id = $1 and (bill_id = $2 or payment_id = $3) order by created_at', [u.id, id, pay])).map(r => r.kind);
  expect(await told(asha)).toEqual(['bill-added', 'bill-edited']);
  expect(await told(tej)).toEqual(['dispute', 'dispute-resolved', 'payment-asks']);
});

it('Watching: a save that fails is counted without personal details, and the owner is told', async () => {
  await app.db.q('alter table contacts rename to contacts_away');
  try { expect((await tej.fails('POST', '/people', { name: 'Ravi Secret' })).status).toBe(500); } finally { await app.db.q('alter table contacts_away rename to contacts'); }
  const saved = await events('save-failed');
  expect(saved).toEqual([{ route: '/api/people', code: '42P01' }]);
  const r = await app.raw('GET', '/jobs/nightly', { headers: { authorization: 'Bearer cron' } });
  expect((await r.json()).steps.failures).toEqual({ saves: 1 });
  expect((await app.db.q("select data from activity where person_id = $1 and data->>'code' = 'save-failed'", [owner.id]))[0].data.text).toContain('1 save(s) did not work');
});

it('Watching: a function or query that takes seconds is recorded as slow', async () => {
  await app.db.q(`create function dawdle() returns trigger language plpgsql as $$ begin perform pg_sleep(3); return new; end $$`);
  await app.db.q('create trigger dawdle before insert on contacts for each row execute function dawdle()');
  try { await tej.post('/people', { name: 'Slow Ravi' }); } finally { await app.db.q('drop function dawdle cascade'); }
  expect((await events('slow')).length, 'nothing on the server writes a "slow" event').toBeGreaterThan(0);
});

it('Security: every page is sent with strict browser protections, from Singapore, with one nightly job', () => {
  const headersFor = (path: string) => Object.assign({}, ...OUTPUT.routes.flatMap(r => ('headers' in r && r.headers && new RegExp(r.src!).test(path) ? [r.headers] : []))) as Record<string, string>;
  for (const path of ['/', '/index.html', '/assets/a.js']) {
    const h = headersFor(path);
    expect(h['Strict-Transport-Security']).toMatch(/max-age=\d{8}/);
    expect(h['X-Frame-Options']).toBe('DENY');
    const csp = h['Content-Security-Policy'];
    for (const rule of ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"]) expect(csp).toContain(rule);
    expect(csp.split(';').find(r => r.trim().startsWith('script-src'))).not.toMatch(/unsafe-inline|'unsafe-eval'|\*/);
  }
  expect(headersFor('/api/config')).toMatchObject({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' });
  expect(FUNCTION.regions).toEqual(['sin1']);
  expect(OUTPUT.crons).toHaveLength(1);
});

it('B10: the owner of a group records a payment between two friends without the app, and the receiver confirms it with a link', async () => {
  const group = uuid();
  const [ravi, bala] = (await Promise.all(['Ravi', 'Bala'].map(name => tej.post('/people', { name })))).map(r => r.person.id as string);
  await tej.post('/groups', { id: group, name: 'Goa', type: 'travel', memberIds: [asha.id, ravi, bala] });
  await asha.post(`/groups/${group}/join`);
  await tej.post('/bills', { id: uuid(), bill: input(ravi, [ravi, bala], 20000, group) });
  const payment = (over: object = {}) => ({ from: bala, to: ravi, amount: 10000, method: 'cash', date: '2026-12-02', allocations: [{ scope: group, amount: 10000 }], ...over });
  const owed = async () => ((await tej.get(`/groups/${group}/simplify`)).now as { from: string; to: string; amount: number }[]).map(t => [t.from, t.to, t.amount]);

  // Only the owner, only for two people without the app, and only inside that group.
  expect(await asha.fails('POST', '/payments', { id: uuid(), payment: payment() })).toMatchObject({ status: 403 });
  expect(await meera.fails('POST', '/payments', { id: uuid(), payment: payment() })).toMatchObject({ status: 403 });
  expect(await tej.fails('POST', '/payments', { id: uuid(), payment: payment({ to: asha.id }) })).toMatchObject({ status: 403 });
  expect(await tej.fails('POST', '/payments', { id: uuid(), payment: payment({ allocations: [{ scope: 'direct', amount: 10000 }] }) })).toMatchObject({ status: 403 });
  expect(await tej.fails('POST', '/payments', { id: uuid(), payment: payment({ amount: 10001, allocations: [{ scope: group, amount: 10001 }] }) })).toMatchObject({ status: 422 });

  const id = uuid();
  expect((await tej.post('/payments', { id, payment: payment() })).payment).toMatchObject({ status: 'pending', recordedBy: tej.id });
  expect(await owed()).toEqual([[bala, ravi, 10000]]);
  expect((await tej.get('/payments/' + id)).can).toEqual({ decide: false, correct: false, cancel: true });
  expect((await asha.get('/payments/' + id)).can).toEqual({ decide: false, correct: false, cancel: false });
  expect(await tej.fails('POST', `/payments/${id}/decide`, { confirm: true })).toMatchObject({ status: 403 });
  expect(await asha.fails('POST', `/payments/${id}/links`)).toMatchObject({ status: 403 });

  const code = ((await tej.post(`/payments/${id}/links`)) as { url: string }).url.split('/').at(-1)!;
  const r = await app.raw('POST', '/open/' + code, { body: { changeId: uuid(), reply: 'confirm' } });
  const said = await r.json();
  expect(r.status, JSON.stringify(said)).toBe(200);
  expect((await tej.get('/payments/' + id)).payment.status).toBe('confirmed');
  expect(await owed()).toEqual([]);
  expect((await app.db.q("select kind from activity where person_id = $1 and payment_id = $2", [tej.id, id])).map(a => a.kind)).toEqual(['payment-confirmed']);

  // A mistake can still be taken back, because neither of the two can do it.
  await tej.post(`/payments/${id}/cancel`, { reason: 'Wrong amount' });
  expect(await owed()).toEqual([[bala, ravi, 10000]]);
});

it('L4: group members who are not on a bill read about it in Activity, without their share and without an action', async () => {
  const group = uuid();
  await tej.post('/groups', { id: group, name: 'Office', type: 'work', memberIds: [asha.id, meera.id] });
  const id = uuid();
  await tej.post('/bills', { id, bill: input(tej.id, [tej.id, asha.id], 3000, group) });
  const got = async (u: User) => app.db.one('select kind, needs_action, data from activity where person_id = $1 and bill_id = $2', [u.id, id]);
  expect(await got(meera)).toEqual({ kind: 'bill-added', needs_action: false, data: { title: 'Dinner', total: 3000, watching: 1 } });
  expect(await got(asha)).toMatchObject({ needs_action: true, data: { share: 1500 } });
  expect(await got(tej)).toBeNull();
});

it('Watching: a page that cannot be loaded because the server broke is recorded too', async () => {
  await app.db.q('alter table payments rename to payments_away');
  try { expect((await tej.fails('GET', '/payments')).status).toBe(500); } finally { await app.db.q('alter table payments_away rename to payments'); }
  expect(await events('load-failed')).toEqual([{ route: '/api/payments', code: '42P01' }]);
});

it('How we will know it works: once in 30 days the owner gets counts, never names or amounts', async () => {
  await app.db.q("delete from app_events where name = 'month'");
  await app.db.q("delete from activity where data->>'code' = 'month'");
  const run = async () => (await (await app.raw('GET', '/jobs/nightly', { headers: { authorization: 'Bearer cron' } })).json()).steps.month;
  const c = await run();
  expect(Object.values(c).every(v => typeof v === 'number' && v >= 0), JSON.stringify(c)).toBe(true);
  expect(c.groups).toBeGreaterThan(c.groups_settled);
  expect(c).toMatchObject({ links: 1, links_answered: 1, disputes: 1, disputes_open: 0 });
  expect(await run()).toBe('not today');
  const told = await app.db.q("select data from activity where person_id = $1 and data->>'code' = 'month'", [owner.id]);
  expect(told).toHaveLength(1);
  expect(told[0].data.text).toContain('Bill links answered: 1 of 1');
});

it('A group of 50 people: bills stay exact and every answer is quick', async () => {
  const group = uuid();
  const names = Array.from({ length: 49 }, (_, i) => `Friend ${i + 1}`);
  const ids: string[] = [];
  for (const name of names) ids.push((await meera.post('/people', { name })).person.id);
  await meera.post('/groups', { id: group, name: 'Wedding', type: 'party', memberIds: ids });
  const all = [meera.id, ...ids];
  for (let i = 0; i < 10; i++) await meera.post('/bills', { id: uuid(), bill: input(all[i * 3], all, 1000001 + i, group) });
  for (const path of ['/snapshot', `/bills?scope=${group}`, `/groups/${group}/simplify`]) {
    const start = Date.now();
    await meera.get(path);
    expect(Date.now() - start, path).toBeLessThan(1500);
  }
  const plan = await meera.get(`/groups/${group}/simplify`);
  expect(Object.values(plan.nets as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(0);
  expect(plan.exact).toBe(false);
  expect(plan.plan.length).toBeLessThan(50);
  expect(await meera.fails('POST', `/groups/${group}/members`, { add: [asha.id] })).toMatchObject({ status: 422 });
});
