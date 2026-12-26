import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { ActivityItem, Bill, BillInput } from '../../shared/api';
import { computeSplit, splitEqually } from '../../shared/money/split';
import { findMismatches } from '../../server/balances';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let tej: User, asha: User, meera: User;
let guest: string;

const input = (who: string[], over: Partial<BillInput> = {}): BillInput => {
  const total = over.total ?? 1200;
  return { title: 'Cab', total, date: '2026-12-01', category: 'travel', groupId: null, payers: [{ id: tej.id, amount: total }], participants: who, method: 'equal', input: {}, shares: splitEqually(total, who), ...over };
};
const add = async (u: User, b: BillInput): Promise<Bill> => (await u.post('/bills', { id: uuid(), bill: b })).bill;
const asks = async (u: User, billId: string): Promise<string[]> => (await u.get('/snapshot')).actions.filter((a: ActivityItem) => a.billId === billId).map((a: ActivityItem) => a.kind).sort();
const receipt = async (by: User) => { const id = uuid(); await app.db.q("insert into receipts (id, uploaded_by, path, mime, bytes) values ($1, $2, 'x', 'image/png', 1)", [id, by.id]); return id; };

beforeAll(async () => {
  app = await startApp();
  [tej, asha, meera] = [await app.user('Tej'), await app.user('Asha'), await app.user('Meera')];
  guest = uuid();
  await app.db.q("insert into people (id, name, kind, created_by) values ($1, 'Ravi', 'guest', $2)", [guest, tej.id]);
  for (const p of [asha.id, meera.id, guest]) await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [tej.id, p]);
});

it('tells people who are added to or taken off a direct bill, and hides it from those taken off', async () => {
  const bill = await add(tej, input([tej.id, asha.id, guest]));
  await tej.put('/bills/' + bill.id, { version: 1, reason: 'Wrong person', bill: input([tej.id, meera.id, guest]) });
  expect(await asks(asha, bill.id)).toEqual([]);
  expect((await asha.fails('GET', '/bills/' + bill.id)).status).toBe(404);
  expect(await asks(meera, bill.id)).toEqual(['bill-added']);
  expect((await app.db.one('select count(*) n from activity where person_id = $1', [guest]))!.n).toBe(0);
  expect((await tej.fails('PUT', '/bills/' + bill.id, { version: 2, reason: 'x', bill: input([meera.id, guest], { payers: [{ id: meera.id, amount: 1200 }] }) })).status).toBe(422);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('keeps an answer when only the title changes, without asking again', async () => {
  const bill = await add(tej, input([tej.id, asha.id]));
  await asha.post(`/bills/${bill.id}/reply`, { reply: 'accept', version: 1 });
  const { bill: after } = await tej.put('/bills/' + bill.id, { version: 1, reason: 'Name', bill: input([tej.id, asha.id], { title: 'Airport cab' }) });
  expect(after.replies[asha.id]).toBe('accepted');
  expect(await asks(asha, bill.id)).toEqual([]);
  expect((await tej.fails('PUT', '/bills/' + bill.id, { version: 2, reason: 'x', bill: input([tej.id, asha.id], { title: 'Airport cab' }) })).message).toContain('Nothing');
  expect(await asha.fails('POST', `/bills/${bill.id}/reply`, { reply: 'accept', version: 1 })).toMatchObject({ status: 409, latest: { version: 2 } });
});

it('a question leaves the balance alone, a dispute replaces it, and closing one leaves the other open', async () => {
  const bill = await add(tej, input([tej.id, asha.id, meera.id]));
  const reply = (u: User, kind: string, text?: string) => u.post(`/bills/${bill.id}/reply`, { reply: kind, text, version: 1 });
  const before = (await asha.get('/snapshot')).balances;
  await reply(asha, 'question', 'Which cab?');
  expect((await asha.get('/snapshot')).balances).toEqual(before);
  expect(await asks(asha, bill.id)).toEqual(['bill-added']);
  await reply(asha, 'dispute', 'I walked');
  await reply(asha, 'dispute', 'Really');
  await reply(meera, 'dispute', 'Me too');
  const { bill: now, comments } = await tej.get('/bills/' + bill.id);
  expect(now.disputes.map((d: Bill['disputes'][number]) => [d.kind, d.state])).toEqual([['question', 'resolved'], ['dispute', 'open'], ['dispute', 'open']]);
  expect(comments).toHaveLength(4);
  await reply(asha, 'accept');
  expect(await asks(tej, bill.id)).toEqual(['dispute']);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('uses a receipt once, and only the caller can use their own', async () => {
  const [mine, hers] = [await receipt(tej), await receipt(asha)];
  expect((await tej.fails('POST', '/bills', { id: uuid(), bill: input([tej.id, asha.id], { receiptId: hers }) })).status).toBe(422);
  const bill = await add(tej, input([tej.id, asha.id], { receiptId: mine }));
  expect(bill.receiptId).toBe(mine);
  expect((await tej.fails('POST', '/bills', { id: uuid(), bill: input([tej.id, asha.id], { receiptId: mine }) })).status).toBe(422);
  expect((await tej.put('/bills/' + bill.id, { version: 1, reason: 'No image', bill: input([tej.id, asha.id]) })).bill.receiptId).toBeUndefined();
  expect((await app.db.one('select removed_at from receipts where id = $1', [mine]))!.removed_at).not.toBeNull();
});

it('accepts every split method, and answers clearly when items cost nothing', async () => {
  const who = [tej.id, asha.id];
  const item = (price: number) => ({ id: '1', name: 'Tea', price, qty: 2, people: who });
  const inputs: [BillInput['method'], BillInput['input']][] = [
    ['exact', { exact: { [tej.id]: 200, [asha.id]: 1000 } }], ['percent', { percent: { [tej.id]: 2500, [asha.id]: 7500 } }],
    ['shares', { shares: { [tej.id]: 1, [asha.id]: 2 } }], ['items', { items: [item(500)], extras: { tax: 200, tip: 0, service: 0, discount: 0 } }],
  ];
  for (const [method, typed] of inputs) expect((await add(tej, input(who, { method, input: typed, shares: computeSplit(method, 1200, who, typed).shares }))).method).toBe(method);
  const free = { items: [item(0)], extras: { tax: 1200, tip: 0, service: 0, discount: 0 } };
  expect((await tej.fails('POST', '/bills', { id: uuid(), bill: input(who, { method: 'items', input: free, shares: computeSplit('items', 1200, who, free).shares }) })).status).toBe(422);
});

it('an old group bill can still be fixed after someone on it left, but the one who left cannot change bills', async () => {
  const group = uuid();
  await tej.post('/groups', { id: group, name: 'Flat', type: 'home', memberIds: [asha.id, meera.id] });
  const even = { groupId: group, payers: [{ id: tej.id, amount: 600 }, { id: asha.id, amount: 600 }] };
  const bill = await add(asha, input([tej.id, asha.id], even));
  await asha.post(`/groups/${group}/leave`);
  expect((await asha.get('/bills/' + bill.id)).can).toMatchObject({ edit: false, delete: false, reply: true });
  expect((await asha.fails('DELETE', '/bills/' + bill.id)).status).toBe(403);
  await tej.put('/bills/' + bill.id, { version: 1, reason: 'Name', bill: input([tej.id, asha.id], { ...even, title: 'Gas' }) });
  expect((await tej.fails('PUT', '/bills/' + bill.id, { version: 2, reason: 'Move', bill: input([tej.id, asha.id], { groupId: null }) })).message).toContain('moved');
  expect((await tej.fails('POST', '/bills', { id: uuid(), bill: input([tej.id, asha.id], even) })).status).toBe(422);
});
