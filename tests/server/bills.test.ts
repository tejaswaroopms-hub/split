import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { Bill, BillInput, Snapshot } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { findMismatches } from '../../server/balances';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let tej: User, asha: User, meera: User, ravi: User, stranger: User;
let group: string;

const today = new Date().toISOString().slice(0, 10);
const equal = (total: number, who: string[], payer: string, over: Partial<BillInput> = {}): BillInput => ({
  title: 'Dinner', total, date: today, category: 'food', groupId: group, payers: [{ id: payer, amount: total }],
  participants: who, method: 'equal', input: {}, shares: splitEqually(total, who), ...over,
});
const exact = (shares: Record<string, number>, payer: string, over: Partial<BillInput> = {}): BillInput => {
  const total = Object.values(shares).reduce((a, b) => a + b, 0);
  return equal(total, Object.keys(shares), payer, { method: 'exact', input: { exact: shares }, shares, ...over });
};
const add = async (u: User, bill: BillInput): Promise<Bill> => (await u.post('/bills', { id: uuid(), bill })).bill;
const snap = (u: User): Promise<Snapshot> => u.get('/snapshot');
const owes = async (u: User) => (await snap(u)).groups.find(g => g.id === group)!.owes;

beforeAll(async () => {
  app = await startApp();
  [tej, asha, meera, ravi, stranger] = [await app.user('Tej'), await app.user('Asha'), await app.user('Meera'), await app.user('Ravi'), await app.user('Stranger')];
  for (const u of [asha, meera, ravi]) await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [tej.id, u.id]);
  group = uuid();
  await tej.post('/groups', { id: group, name: 'Goa', type: 'travel', memberIds: [asha.id, meera.id, ravi.id] });
  for (const u of [asha, meera, ravi]) await u.post(`/groups/${group}/join`);
});

it('changes one share of ₹2,000 to ₹200 and makes the other three ₹600', async () => {
  const all = [tej.id, asha.id, meera.id, ravi.id];
  const bill = await add(tej, equal(200000, all, tej.id));
  expect(Object.values(bill.shares)).toEqual([50000, 50000, 50000, 50000]);
  expect(bill.replies).toEqual({ [tej.id]: 'accepted', [asha.id]: 'waiting', [meera.id]: 'waiting', [ravi.id]: 'waiting' });
  await asha.post(`/bills/${bill.id}/reply`, { reply: 'accept', version: 1 });

  const next = exact({ [tej.id]: 60000, [asha.id]: 60000, [meera.id]: 60000, [ravi.id]: 20000 }, tej.id);
  const { bill: after } = await tej.put(`/bills/${bill.id}`, { version: 1, reason: 'Ravi ate little', bill: next });
  expect(after).toMatchObject({ total: 200000, version: 2, shares: next.shares });
  expect(after.replies).toEqual({ [tej.id]: 'accepted', [asha.id]: 'review', [meera.id]: 'waiting', [ravi.id]: 'waiting' });
  const { history } = await asha.get('/bills/' + bill.id);
  expect(history.at(-1)).toMatchObject({ what: 'edited', reason: 'Ravi ate little', before: { shares: bill.shares }, after: { shares: next.shares } });
  expect(history.at(-1).before.title).toBeUndefined();
  // One open request per bill, not one per change.
  expect((await snap(asha)).actions.filter(a => a.billId === bill.id).map(a => a.kind)).toEqual(['bill-edited']);
  expect(await findMismatches(app.db)).toEqual([]);
  await tej.del('/bills/' + bill.id);
});

it('works out two payers (US-04A)', async () => {
  const bill = await add(tej, equal(300000, [tej.id, asha.id, meera.id, ravi.id], tej.id, { payers: [{ id: tej.id, amount: 180000 }, { id: asha.id, amount: 120000 }] }));
  const net: Record<string, number> = {};
  for (const t of await owes(ravi)) { net[t.to] = (net[t.to] ?? 0) + t.amount; net[t.from] = (net[t.from] ?? 0) - t.amount; }
  expect(net).toEqual({ [tej.id]: 105000, [asha.id]: 45000, [meera.id]: -75000, [ravi.id]: -75000 });
  await tej.del('/bills/' + bill.id);
  expect(await owes(ravi)).toEqual([]);
});

it('refuses bills that do not add up', async () => {
  const good = equal(1000, [tej.id, asha.id], tej.id);
  const bad: Partial<BillInput>[] = [
    { shares: { [tej.id]: 499, [asha.id]: 501 } },
    { payers: [{ id: tej.id, amount: 999 }] },
    { payers: [{ id: tej.id, amount: 500 }, { id: tej.id, amount: 500 }] },
    { participants: [tej.id, tej.id] },
    { participants: [tej.id], shares: { [tej.id]: 1000 } },
    { input: { exact: { [ravi.id]: 5 } } },
    { title: '   ' }, { date: '2026-02-31' }, { date: '1970-01-01' }, { total: 10.5 },
    { participants: [tej.id, stranger.id], shares: splitEqually(1000, [tej.id, stranger.id]) },
    { groupId: null, participants: [tej.id, stranger.id], shares: splitEqually(1000, [tej.id, stranger.id]) },
  ];
  for (const b of bad) expect(await tej.fails('POST', '/bills', { id: uuid(), bill: { ...good, ...b } }), JSON.stringify(b)).toMatchObject({ status: 422 });
});

it('saves the same changeId once', async () => {
  const body = { changeId: uuid(), id: uuid(), bill: equal(1000, [tej.id, asha.id], tej.id) };
  const [a, b] = await Promise.all([tej.post('/bills', body), tej.post('/bills', body)]);
  expect(a.bill).toEqual(b.bill);
  expect((await app.db.one('select count(*) n from bills where id = $1', [body.id]))!.n).toBe(1);
  await tej.del('/bills/' + body.id);
});

it('lets one of two editors win and shows the other the newest version', async () => {
  const bill = await add(asha, equal(1000, [asha.id, meera.id], asha.id));
  const edit = (u: User, title: string) => u.call('PUT', '/bills/' + bill.id, { version: 1, reason: 'Name', bill: equal(1000, [asha.id, meera.id], asha.id, { title }) });
  const got = await Promise.all([edit(asha, 'Lunch'), edit(tej, 'Snacks')]);
  expect(got.map(r => r.status).sort()).toEqual([200, 409]);
  const [won, lost] = got[0].status === 200 ? got : [got[1], got[0]];
  expect(lost.data.error).toMatchObject({ code: 'conflict', latest: { version: 2, title: won.data.bill.title } });
  expect(await meera.fails('PUT', '/bills/' + bill.id, { version: 2, reason: 'No', bill: equal(1000, [asha.id, meera.id], asha.id) })).toMatchObject({ status: 403 });
  await asha.del('/bills/' + bill.id);
});

it('sets a disputed share aside, and counts it again once sorted out', async () => {
  const bill = await add(tej, equal(80000, [tej.id, asha.id, ravi.id, meera.id], tej.id));
  const mine = async () => (await owes(ravi)).find(t => t.from === ravi.id)?.amount ?? 0;
  expect(await mine()).toBe(20000);
  expect(await ravi.fails('POST', `/bills/${bill.id}/reply`, { reply: 'dispute', version: 1 })).toMatchObject({ field: 'text' });
  const { bill: disputed } = await ravi.post(`/bills/${bill.id}/reply`, { reply: 'dispute', text: 'I left early', version: 1 });
  expect(await mine()).toBe(0);
  expect((await snap(ravi)).disputed).toMatchObject([{ billId: bill.id, amount: 20000, direction: 'owe', personId: tej.id, scope: group }]);
  expect((await snap(tej)).actions.some(a => a.kind === 'dispute' && a.billId === bill.id)).toBe(true);

  const disputeId = disputed.disputes[0].id;
  expect(await asha.fails('POST', `/bills/${bill.id}/resolve`, { disputeId })).toMatchObject({ status: 403 });
  expect(await tej.fails('POST', `/bills/${bill.id}/resolve`, { disputeId })).toMatchObject({ status: 422 });
  await tej.post(`/bills/${bill.id}/comments`, { text: 'You had the starter' });
  await tej.post(`/bills/${bill.id}/resolve`, { disputeId });
  expect(await mine()).toBe(20000);
  expect((await snap(tej)).actions.some(a => a.kind === 'dispute')).toBe(false);
  expect((await snap(ravi)).actions.some(a => a.kind === 'dispute-resolved' && a.billId === bill.id)).toBe(true);
  expect(await findMismatches(app.db)).toEqual([]);
  await tej.del('/bills/' + bill.id);
});

it('restores a deleted bill with its balance and its open requests', async () => {
  const bill = await add(tej, equal(1000, [tej.id, asha.id], tej.id));
  const asked = async () => (await snap(asha)).actions.filter(a => a.billId === bill.id).length;
  const before = await owes(tej);
  expect(await asked()).toBe(1);
  expect((await tej.del('/bills/' + bill.id)).bill.status).toBe('deleted');
  expect([await owes(tej), await asked()]).toEqual([[], 0]);
  expect(await asha.fails('POST', `/bills/${bill.id}/restore`)).toMatchObject({ status: 403 });
  await tej.post(`/bills/${bill.id}/restore`);
  expect([await owes(tej), await asked()]).toEqual([before, 1]);
  await tej.del('/bills/' + bill.id);
});
