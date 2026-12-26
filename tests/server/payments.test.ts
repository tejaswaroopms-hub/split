import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import type { Bill, BillInput, Payment, PaymentDetail, PaymentInput, Snapshot } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { findMismatches } from '../../server/balances';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let tej: User, asha: User, meera: User, stranger: User;
let group: string;
const today = new Date().toISOString().slice(0, 10);

const bill = async (payer: User, who: User[], total: number, groupId: string | null): Promise<Bill> => {
  const ids = who.map(u => u.id);
  const b: BillInput = { title: 'Dinner', total, date: today, category: 'food', groupId, payers: [{ id: payer.id, amount: total }], participants: ids, method: 'equal', input: {}, shares: splitEqually(total, ids) };
  return (await payer.post('/bills', { id: uuid(), bill: b })).bill;
};
const pay = (from: { id: string }, to: { id: string }, parts: Record<string, number>, over: Partial<PaymentInput> = {}): PaymentInput => ({
  from: from.id, to: to.id, amount: Object.values(parts).reduce((a, b) => a + b, 0), method: 'upi', date: today, allocations: Object.entries(parts).map(([scope, amount]) => ({ scope, amount })), ...over,
});
const record = async (u: User, payment: PaymentInput): Promise<Payment> => (await u.post('/payments', { id: uuid(), payment })).payment;
const refuse = (u: User, payment: PaymentInput) => u.fails('POST', '/payments', { id: uuid(), payment });
const snap = (u: User): Promise<Snapshot> => u.get('/snapshot');
/** What the first owes the second in one scope. */
const owes = async (a: User, b: User, scope: string) => {
  const x = (await snap(a)).balances.find(t => t.scope === scope && [t.from, t.to].includes(b.id));
  return !x ? 0 : x.from === a.id ? x.amount : -x.amount;
};
const asks = async (u: User, id: string) => (await snap(u)).actions.filter(a => a.paymentId === id).map(a => a.kind);
const news = async (u: User, id: string) => (await app.db.q('select kind from activity where person_id = $1 and payment_id = $2 order by created_at', [u.id, id])).map(r => r.kind);

beforeAll(async () => {
  app = await startApp();
  [tej, asha, meera, stranger] = [await app.user('Tej'), await app.user('Asha'), await app.user('Meera'), await app.user('Stranger')];
  for (const u of [asha, meera]) await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [tej.id, u.id]);
});
/** A new group each time. Asha owes Tej ₹500 there. */
beforeEach(async () => {
  group = uuid();
  await tej.post('/groups', { id: group, name: 'Goa', type: 'travel', memberIds: [asha.id, meera.id] });
  for (const u of [asha, meera]) await u.post(`/groups/${group}/join`);
  await bill(tej, [tej, asha], 100000, group);
});

it('counts only after the receiver confirms, and tells the right person each time', async () => {
  const p = await record(asha, pay(asha, tej, { [group]: 30000 }, { note: 'GPay', upiRef: '629712345678' }));
  expect(p).toMatchObject({ status: 'pending', recordedBy: asha.id, note: 'GPay', allocations: [{ scope: group, amount: 30000 }], version: 1 });
  expect(await owes(asha, tej, group)).toBe(50000);
  expect((await snap(tej)).pending.map(x => x.id)).toContain(p.id);
  expect([await asks(tej, p.id), await asks(asha, p.id)]).toEqual([['payment-asks'], []]);

  expect(await asha.fails('POST', `/payments/${p.id}/decide`, { confirm: true })).toMatchObject({ status: 403 });
  expect(await meera.fails('POST', `/payments/${p.id}/decide`, { confirm: true })).toMatchObject({ status: 403 });
  const got = await Promise.all([1, 2].map(() => tej.call('POST', `/payments/${p.id}/decide`, { confirm: true })));
  expect(got.map(r => r.status)).toEqual([200, 200]);
  expect(await owes(asha, tej, group)).toBe(20000);
  expect([await asks(tej, p.id), await news(asha, p.id)]).toEqual([[], ['payment-confirmed']]);
  expect(await tej.fails('POST', `/payments/${p.id}/decide`, { confirm: false })).toMatchObject({ status: 409, latest: { status: 'confirmed' } });
  const { history, can } = (await tej.get('/payments/' + p.id)) as PaymentDetail;
  expect(history.map(h => [h.what, h.by])).toEqual([['recorded', asha.id], ['confirmed', tej.id]]);
  expect(can).toEqual({ decide: false, correct: false, cancel: true });
  expect(await findMismatches(app.db)).toEqual([]);
});

it('leaves the balance alone when the money did not come', async () => {
  const p = await record(asha, pay(asha, tej, { [group]: 50000 }));
  await tej.post(`/payments/${p.id}/decide`, { confirm: false, reason: 'Not in my bank' });
  expect(await owes(asha, tej, group)).toBe(50000);
  expect((await app.db.one("select data from activity where person_id = $1 and payment_id = $2 and kind = 'payment-rejected'", [asha.id, p.id]))!.data).toMatchObject({ reason: 'Not in my bank', amount: 50000 });
  // The amount is free to be paid again.
  await record(asha, pay(asha, tej, { [group]: 50000 }));
});

it('counts at once when the receiver records it', async () => {
  const p = await record(tej, pay(asha, tej, { [group]: 50000 }, { method: 'cash' }));
  expect(p.status).toBe('confirmed');
  expect(p.decidedAt).toBeGreaterThan(0);
  expect(await owes(asha, tej, group)).toBe(0);
  expect(await news(asha, p.id)).toEqual(['payment-confirmed']);
});

it('refuses more than is owed, counting payments that still wait', async () => {
  expect(await refuse(asha, pay(asha, tej, { [group]: 50001 }))).toMatchObject({ status: 422, field: 'amount' });
  expect(await refuse(tej, pay(asha, tej, { [group]: 50001 }))).toMatchObject({ status: 422 });
  expect(await refuse(tej, pay(tej, asha, { [group]: 1 }))).toMatchObject({ status: 422 });
  await record(asha, pay(asha, tej, { [group]: 30000 }));
  expect((await refuse(asha, pay(asha, tej, { [group]: 20001 }))).message).toContain('₹200');
  expect(await refuse(tej, pay(asha, tej, { [group]: 20001 }))).toMatchObject({ status: 422 });
  await record(asha, pay(asha, tej, { [group]: 20000 }));
  expect(await refuse(asha, pay(asha, tej, { [group]: 1 }))).toMatchObject({ status: 422 });
});

it('accepts only one of two full payments recorded at the same moment', async () => {
  for (const [a, b] of [[asha, asha], [asha, tej]]) {
    const got = await Promise.all([a, b].map(u => u.call('POST', '/payments', { id: uuid(), payment: pay(asha, tej, { [group]: 50000 }) })));
    expect(got.map(r => r.status).sort()).toEqual([200, 422]);
    const done = got.find(r => r.status === 200)!.data.payment as Payment;
    if (done.status === 'pending') await tej.post(`/payments/${done.id}/decide`, { confirm: false });
  }
  expect(await findMismatches(app.db)).toEqual([]);
});

it('saves the same payment once', async () => {
  const body = { changeId: uuid(), id: uuid(), payment: pay(asha, tej, { [group]: 100 }) };
  const [a, b] = await Promise.all([asha.post('/payments', body), asha.post('/payments', body)]);
  expect(a).toEqual(b);
  expect(await asha.fails('POST', '/payments', { ...body, changeId: uuid() })).toMatchObject({ status: 409 });
});

it('keeps group and direct balances apart, and clears opposite ones only as far as they go', async () => {
  const before = await owes(tej, asha, 'direct');
  await bill(asha, [tej, asha], 40000, null);
  // Asha owes ₹500 in the group, and Tej owes Asha ₹200 directly. ₹300 settles both.
  expect(await owes(tej, asha, 'direct')).toBe(before + 20000);
  expect(await refuse(asha, pay(asha, tej, { [group]: 50000, direct: -20001 }))).toMatchObject({ status: 422 });
  expect(await refuse(asha, pay(asha, tej, { direct: 100 }))).toMatchObject({ status: 422 });
  const p = await record(asha, pay(asha, tej, { [group]: 50000, direct: -20000 }));
  expect(p.amount).toBe(30000);
  // The ₹200 is spoken for while this waits.
  expect(await refuse(tej, pay(tej, asha, { direct: 1 }))).toMatchObject({ status: 422 });
  await tej.post(`/payments/${p.id}/decide`, { confirm: true });
  expect([await owes(asha, tej, group), await owes(tej, asha, 'direct')]).toEqual([0, 0]);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('refuses payments that make no sense', async () => {
  const good = pay(asha, tej, { [group]: 1000 });
  const other = uuid();
  await meera.post('/groups', { id: other, name: 'Other', type: 'home', memberIds: [tej.id] });
  for (const over of [
    { amount: 999 }, { amount: 0 }, { amount: 10.5 }, { allocations: [] }, { allocations: [{ scope: group, amount: 500 }, { scope: group, amount: 500 }] },
    { allocations: [{ scope: group, amount: 1000 }, { scope: 'direct', amount: 0 }] }, { allocations: [{ scope: other, amount: 1000 }] }, { allocations: [{ scope: uuid(), amount: 1000 }] },
    { date: '2026-02-31' }, { date: '2999-01-01' }, { to: asha.id }, { to: stranger.id }, { to: uuid() }, { upiRef: '123' }, { receiptId: uuid() },
  ]) expect(await refuse(asha, { ...good, ...over }), JSON.stringify(over)).toMatchObject({ status: 422 });
  expect(await refuse(meera, good)).toMatchObject({ status: 403 });
  expect(await refuse(stranger, good)).toMatchObject({ status: 403 });
});

it('does not take payments between people who blocked each other', async () => {
  await tej.post(`/people/${asha.id}/block`, { on: true });
  expect(await refuse(tej, pay(asha, tej, { [group]: 100 }))).toMatchObject({ status: 422 });
  expect(await refuse(asha, pay(asha, tej, { [group]: 100 }))).toMatchObject({ status: 403 });
  await tej.post(`/people/${asha.id}/block`, { on: false });
  await record(asha, pay(asha, tej, { [group]: 100 }));
});

it('corrects a payment with a reason, asks the receiver again, and keeps the first record', async () => {
  const p = await record(asha, pay(asha, tej, { [group]: 30000 }));
  await tej.post(`/payments/${p.id}/decide`, { confirm: true });
  const fix = (u: User, version: number, amount: number, reason = 'Typed it wrong') => u.call('PUT', '/payments/' + p.id, { version, reason, payment: pay(asha, tej, { [group]: amount }) });
  expect((await fix(asha, 2, 25000, '')).status).toBe(422);
  expect((await fix(tej, 2, 25000)).status).toBe(403);
  expect((await fix(asha, 1, 25000)).status).toBe(409);
  // ₹200 is still open and ₹300 goes back first, so ₹500 is the most.
  expect((await fix(asha, 2, 50001)).status).toBe(422);
  const r = await fix(asha, 2, 50000);
  expect(r.data.payment).toMatchObject({ status: 'pending', amount: 50000, version: 3 });
  expect(await owes(asha, tej, group)).toBe(50000);
  expect(await asks(tej, p.id)).toEqual(['payment-asks']);
  expect((await fix(asha, 3, 50000)).status).toBe(422);
  // An answer to the old version is refused.
  expect(await tej.fails('POST', `/payments/${p.id}/decide`, { confirm: true, version: 2 })).toMatchObject({ status: 409 });
  await tej.post(`/payments/${p.id}/decide`, { confirm: true, version: 3 });
  expect(await owes(asha, tej, group)).toBe(0);
  const { history } = (await asha.get('/payments/' + p.id)) as PaymentDetail;
  expect(history.map(h => h.what)).toEqual(['recorded', 'confirmed', 'corrected', 'confirmed']);
  expect(history[0].after).toMatchObject({ amount: 30000 });
  expect(history[2]).toMatchObject({ reason: 'Typed it wrong', before: { amount: 30000, status: 'confirmed' }, after: { amount: 50000, status: 'pending' } });

  // The two people stay the same.
  expect(await asha.fails('PUT', '/payments/' + p.id, { version: 4, reason: 'x', payment: pay(asha, meera, { [group]: 100 }) })).toMatchObject({ status: 422, field: 'to' });
});

it('a correction by the receiver stays confirmed and tells the payer', async () => {
  const p = await record(tej, pay(asha, tej, { [group]: 50000 }));
  const { payment } = await tej.put('/payments/' + p.id, { version: 1, reason: 'It was less', payment: pay(asha, tej, { [group]: 10000 }) });
  expect(payment.status).toBe('confirmed');
  expect(await owes(asha, tej, group)).toBe(40000);
  expect(await news(asha, p.id)).toEqual(['payment-confirmed', 'payment-changed']);
});

it('cancels: whoever recorded it while it waits, only the receiver once it is confirmed', async () => {
  const p = await record(asha, pay(asha, tej, { [group]: 50000 }));
  expect(await tej.fails('POST', `/payments/${p.id}/cancel`, { reason: 'x' })).toMatchObject({ status: 403 });
  expect(await asha.fails('POST', `/payments/${p.id}/cancel`, { reason: ' ' })).toMatchObject({ status: 422 });
  await asha.post(`/payments/${p.id}/cancel`, { reason: 'Twice' });
  expect([await asks(tej, p.id), (await news(tej, p.id)).at(-1)]).toEqual([[], 'payment-cancelled']);
  expect(await tej.fails('POST', `/payments/${p.id}/decide`, { confirm: true })).toMatchObject({ status: 409 });

  const q = await record(asha, pay(asha, tej, { [group]: 50000 }));
  await tej.post(`/payments/${q.id}/decide`, { confirm: true });
  expect(await asha.fails('POST', `/payments/${q.id}/cancel`, { reason: 'x' })).toMatchObject({ status: 403 });
  await tej.post(`/payments/${q.id}/cancel`, { reason: 'Wrong person' });
  expect(await owes(asha, tej, group)).toBe(50000);
  expect((await news(asha, q.id)).at(-1)).toBe('payment-cancelled');
  expect(await findMismatches(app.db)).toEqual([]);
});

it('turns the balance the other way when a bill is deleted after paying, and still confirms', async () => {
  const extra = await bill(tej, [tej, asha], 20000, group);
  const p = await record(asha, pay(asha, tej, { [group]: 60000 }));
  await tej.del('/bills/' + extra.id);
  await tej.post(`/payments/${p.id}/decide`, { confirm: true });
  expect(await owes(asha, tej, group)).toBe(-10000);
  // Changing only the note is still possible.
  const { payment } = await asha.put('/payments/' + p.id, { version: 2, reason: 'Note', payment: pay(asha, tej, { [group]: 60000 }, { note: 'Lunch' }) });
  expect(payment).toMatchObject({ status: 'pending', note: 'Lunch' });
  expect(await findMismatches(app.db)).toEqual([]);
});

it('keeps an image with a payment, for its two people only', async () => {
  const png = new Uint8Array(100).fill(3);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { id } = (await (await app.raw('POST', '/receipts', { cookie: asha.cookie, body: png, headers: { 'x-change-id': uuid() } })).json()) as { id: string };
  expect(await refuse(tej, pay(asha, tej, { [group]: 100 }, { receiptId: id }))).toMatchObject({ status: 422, field: 'receiptId' });
  const p = await record(asha, pay(asha, tej, { [group]: 100 }, { receiptId: id }));
  expect(p.receiptId).toBe(id);
  const see = async (u: User) => (await app.raw('GET', '/receipts/' + id, { cookie: u.cookie })).status;
  expect([await see(asha), await see(tej), await see(meera), await see(stranger)]).toEqual([200, 200, 404, 404]);
  await asha.put('/payments/' + p.id, { version: 1, reason: 'Wrong image', payment: pay(asha, tej, { [group]: 100 }) });
  expect(await see(tej)).toBe(404);
});

it('shows a payment to its two people and the group, and to nobody else', async () => {
  const p = await record(asha, pay(asha, tej, { [group]: 100 }));
  await bill(tej, [tej, asha], 200, null);
  const d = await record(asha, pay(asha, tej, { direct: 100 }));
  expect((await meera.get('/payments/' + p.id)).can).toEqual({ decide: false, correct: false, cancel: false });
  for (const [u, id] of [[stranger, p.id], [meera, d.id], [stranger, uuid()], [tej, 'nope']] as [User, string][]) {
    expect(await u.fails('GET', '/payments/' + id)).toMatchObject({ status: 404 });
    if (id !== 'nope') for (const [path, body] of [['decide', { confirm: true }], ['cancel', { reason: 'x' }]] as const) expect(await u.fails('POST', `/payments/${id}/${path}`, body)).toMatchObject({ status: 404 });
  }
  expect((await stranger.get('/payments')).items).toEqual([]);
  expect(await stranger.fails('GET', '/payments?group=' + group)).toMatchObject({ status: 404 });
  expect((await meera.get('/payments?group=' + group)).items.map((x: Payment) => x.id)).toEqual([p.id]);
  expect((await meera.get('/payments?person=' + asha.id)).items).toEqual([]);
  const both = (await asha.get('/payments?person=' + tej.id)).items.map((x: Payment) => x.id);
  expect(both).toEqual(expect.arrayContaining([p.id, d.id]));

  // Someone removed from the group no longer sees it.
  await tej.post(`/groups/${group}/members`, { remove: meera.id });
  expect(await meera.fails('GET', '/payments/' + p.id)).toMatchObject({ status: 404 });
  await tej.post(`/payments/${d.id}/decide`, { confirm: true });
});

it('lists payments a page at a time, newest first', async () => {
  for (let i = 0; i < 33; i++) await record(tej, pay(asha, tej, { [group]: 100 + i }));
  const one = await meera.get('/payments?group=' + group);
  const two = await meera.get(`/payments?group=${group}&before=${one.next}`);
  expect([one.items.length, two.items.length, two.next]).toEqual([30, 3, undefined]);
  expect([...one.items, ...two.items].map((p: Payment) => p.amount)).toEqual(Array.from({ length: 33 }, (_, i) => 132 - i));
});
