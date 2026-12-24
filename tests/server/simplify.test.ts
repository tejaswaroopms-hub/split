import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import type { BillInput, Group, Payment, Snapshot, Transfer } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { findMismatches } from '../../server/balances';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
interface View { now: Transfer[]; plan: Transfer[]; nets: Record<string, number>; exact: boolean }
let app: App;
let tej: User, asha: User, meera: User, ravi: User, stranger: User;
let group: string;
const today = new Date().toISOString().slice(0, 10);

const bill = (payer: User, who: User[], total: number) => {
  const ids = who.map(u => u.id);
  const b: BillInput = { title: 'Dinner', total, date: today, category: 'food', groupId: group, payers: [{ id: payer.id, amount: total }], participants: ids, method: 'equal', input: {}, shares: splitEqually(total, ids) };
  return payer.post('/bills', { id: uuid(), bill: b });
};
const view = (u: User): Promise<View> => u.get(`/groups/${group}/simplify`);
const apply = (u: User, plan: Transfer[]) => u.post(`/groups/${group}/simplify`, { plan });
const undo = (u: User) => u.post(`/groups/${group}/simplify/undo`);
const here = async (u: User): Promise<Group> => ((await u.get('/snapshot')) as Snapshot).groups.find(g => g.id === group)!;
const sorted = (l: Transfer[]) => l.map(t => [t.from, t.to, t.amount]).sort();
const pay = async (from: User, to: User, amount: number, by = from): Promise<Payment> =>
  (await by.post('/payments', { id: uuid(), payment: { from: from.id, to: to.id, amount, method: 'cash', date: today, allocations: [{ scope: group, amount }] } })).payment;

beforeAll(async () => {
  app = await startApp();
  [tej, asha, meera, ravi, stranger] = [await app.user('Tej'), await app.user('Asha'), await app.user('Meera'), await app.user('Ravi'), await app.user('Stranger')];
  for (const u of [asha, meera, ravi]) await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [tej.id, u.id]);
});
/** Asha owes Tej, Meera owes Asha, Ravi owes Meera: three payments that can be fewer. */
beforeEach(async () => {
  group = uuid();
  await tej.post('/groups', { id: group, name: 'Goa', type: 'travel', memberIds: [asha.id, meera.id, ravi.id] });
  for (const u of [asha, meera, ravi]) await u.post(`/groups/${group}/join`);
  await bill(tej, [tej, asha], 60000);
  await bill(asha, [asha, meera], 60000);
  await bill(meera, [meera, ravi], 60000);
});

it('shows the plan to members and applies it for the owner only', async () => {
  const v = await view(ravi);
  expect(v.now).toHaveLength(3);
  expect(v.plan).toEqual([{ from: ravi.id, to: tej.id, amount: 30000 }]);
  expect(v.nets).toEqual({ [tej.id]: 30000, [asha.id]: 0, [meera.id]: 0, [ravi.id]: -30000 });
  expect(v.exact).toBe(true);
  expect(await stranger.fails('GET', `/groups/${group}/simplify`)).toMatchObject({ status: 404 });
  expect(await stranger.fails('POST', `/groups/${group}/simplify`, { plan: v.plan })).toMatchObject({ status: 404 });
  expect(await asha.fails('POST', `/groups/${group}/simplify`, { plan: v.plan })).toMatchObject({ status: 403 });

  const { group: g } = await apply(tej, v.plan);
  expect(sorted(g.owes)).toEqual(sorted(v.plan));
  expect(g.plan).toMatchObject({ transfers: v.plan, by: tej.id, canUndo: true });
  expect((await here(asha)).plan!.canUndo).toBe(false);
  for (const u of [asha, meera, ravi]) expect(await app.db.one("select 1 x from activity where person_id = $1 and group_id = $2 and kind = 'plan-applied'", [u.id, group])).toBeTruthy();
  expect(await tej.fails('POST', `/groups/${group}/simplify`, { plan: v.plan })).toMatchObject({ status: 422 });
  expect(await findMismatches(app.db)).toEqual([]);
});

it('refuses a plan that is old or made up', async () => {
  const { plan } = await view(tej);
  expect(await tej.fails('POST', `/groups/${group}/simplify`, { plan: [{ ...plan[0], amount: 1 }] })).toMatchObject({ status: 409 });
  expect(await tej.fails('POST', `/groups/${group}/simplify`, { plan: [] })).toMatchObject({ status: 409 });
  await bill(tej, [tej, ravi], 200);
  const e = await tej.fails('POST', `/groups/${group}/simplify`, { plan });
  expect(e).toMatchObject({ status: 409, latest: { plan: [{ amount: 30100 }] } });
  // Applied twice at once, it counts once.
  const fresh = (await view(tej)).plan;
  const got = await Promise.all([1, 2].map(() => tej.call('POST', `/groups/${group}/simplify`, { plan: fresh })));
  expect(got.map(r => r.status).sort()).toEqual([200, 422]);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('can be undone until someone records a payment', async () => {
  const before = await here(tej);
  const { plan } = await view(tej);
  await apply(tej, plan);
  expect(await ravi.fails('POST', `/groups/${group}/simplify/undo`)).toMatchObject({ status: 403 });
  const { group: back } = await undo(tej);
  expect(sorted(back.owes)).toEqual(sorted(before.owes));
  expect(back.plan).toBeUndefined();
  expect(await app.db.one("select 1 x from activity where person_id = $1 and group_id = $2 and kind = 'plan-undone'", [ravi.id, group])).toBeTruthy();
  expect(await tej.fails('POST', `/groups/${group}/simplify/undo`)).toMatchObject({ status: 422 });

  await apply(tej, plan);
  const p = await pay(ravi, tej, 1000);
  expect((await here(tej)).plan!.canUndo).toBe(false);
  expect(await tej.fails('POST', `/groups/${group}/simplify/undo`)).toMatchObject({ status: 422 });
  await tej.post(`/payments/${p.id}/decide`, { confirm: false });
  await undo(tej);
  expect(sorted((await here(tej)).owes)).toEqual(sorted(before.owes));
});

it('puts a newer plan on top of an older one, and undoes them one by one', async () => {
  await apply(tej, (await view(tej)).plan);
  await bill(asha, [asha, ravi], 20000);
  await bill(tej, [tej, asha], 30000);
  const middle = await here(tej);
  await apply(tej, (await view(tej)).plan);
  expect(sorted((await undo(tej)).group.owes)).toEqual(sorted(middle.owes));
  const { group: g } = await undo(tej);
  expect(g.plan).toBeUndefined();
  expect(await findMismatches(app.db)).toEqual([]);
});

it('a payment and an undo at the same moment never both win', async () => {
  for (let i = 0; i < 4; i++) {
    await apply(tej, (await view(tej)).plan);
    const [u, p] = await Promise.all([
      tej.call('POST', `/groups/${group}/simplify/undo`),
      ravi.call('POST', '/payments', { id: uuid(), payment: { from: ravi.id, to: tej.id, amount: 1000, method: 'cash', date: today, allocations: [{ scope: group, amount: 1000 }] } }),
    ]);
    expect([u.status, p.status].sort()).toEqual([200, 422]);
    expect(await findMismatches(app.db)).toEqual([]);
    if (p.status === 200) { await ravi.post(`/payments/${p.data.payment.id}/cancel`, { reason: 'x' }); await undo(tej); }
  }
});

it('says so when nothing can be simpler', async () => {
  await apply(tej, (await view(tej)).plan);
  const v = await view(tej);
  expect(v.plan).toEqual(v.now);
  await pay(ravi, tej, 30000, tej);
  expect(await view(tej)).toMatchObject({ now: [], plan: [] });
  expect((await tej.fails('POST', `/groups/${group}/simplify`, { plan: [] })).message).toBe('Nobody owes anything in this group');
});
