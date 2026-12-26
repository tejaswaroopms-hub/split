import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import type { ApiError, Bill, BillDetail, BillInput, BillLink, LinkView, Payment, Person, Snapshot } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { findMismatches } from '../../server/balances';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let tej: User, asha: User, stranger: User;
let ravi: Person, bala: Person;
let group: string;
let bill: Bill;
const today = new Date().toISOString().slice(0, 10);

const input = (payer: string, who: string[], total: number, over: Partial<BillInput> = {}): BillInput => ({
  title: 'Dinner', total, date: today, category: 'food', groupId: group, payers: [{ id: payer, amount: total }], participants: who, method: 'equal', input: {}, shares: splitEqually(total, who), ...over,
});
const add = async (u: User, b: BillInput): Promise<Bill> => (await u.post('/bills', { id: uuid(), bill: b })).bill;
const makeLink = async (u: User, billId: string, personId: string) => {
  const r = (await u.post(`/bills/${billId}/links`, { personId })) as { link: BillLink; url: string };
  return { ...r, code: r.url.split('/').at(-1)! };
};
// Every visit comes from another address, so the limit for one address does not get in the way.
let visit = 0;
const visitor = () => ({ 'x-forwarded-for': `10.0.${visit >> 8}.${visit++ & 255}` });
const open = async (code: string) => {
  const r = await app.raw('GET', '/open/' + code, { headers: visitor() });
  return { status: r.status, view: (await r.json()) as LinkView & { error?: ApiError } };
};
const answer = async (code: string, body: Record<string, unknown>) => {
  const r = await app.raw('POST', '/open/' + code, { headers: visitor(), body: { changeId: uuid(), ...body } });
  return { status: r.status, view: (await r.json()) as LinkView & { error?: ApiError } };
};
const snap = (u: User): Promise<Snapshot> => u.get('/snapshot');

beforeAll(async () => {
  app = await startApp();
  [tej, asha, stranger] = [await app.user('Tej'), await app.user('Asha'), await app.user('Stranger')];
  await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [tej.id, asha.id]);
  await tej.patch('/me', { upi: 'tej@okaxis' });
});
beforeEach(async () => {
  [ravi, bala] = [(await tej.post('/people', { name: 'Ravi' })).person, (await tej.post('/people', { name: 'Bala' })).person];
  group = uuid();
  await tej.post('/groups', { id: group, name: 'Goa', type: 'travel', memberIds: [asha.id, ravi.id, bala.id] });
  await asha.post(`/groups/${group}/join`);
  bill = await add(tej, input(tej.id, [tej.id, asha.id, ravi.id, bala.id], 80000, { upiRef: '629712345678', note: 'Beach' }));
});

it('shows one bill, with nothing else about anybody', async () => {
  const other = await add(tej, input(tej.id, [tej.id, ravi.id], 1000, { title: 'Secret other bill' }));
  const { link, code, url } = await makeLink(tej, bill.id, ravi.id);
  expect(url).toBe('http://split.test/#/open/' + code);
  expect(code).toHaveLength(32);
  expect(link).toMatchObject({ personId: ravi.id, state: 'open' });
  expect(Math.round((link.expiresAt - link.createdAt) / 86400000)).toBe(30);
  expect(JSON.stringify(await app.db.q('select * from links')) + JSON.stringify(await app.db.q('select * from changes'))).not.toContain(code);

  const { status, view } = await open(code);
  expect(status).toBe(200);
  expect(view).toMatchObject({ kind: 'bill', you: { id: ravi.id, name: 'Ravi' }, groupName: 'Goa', bill: { title: 'Dinner', total: 80000, groupId: null }, owe: [{ to: tej.id, amount: 20000, upi: 'tej@okaxis' }], paid: [] });
  expect(view.people.map(p => Object.keys(p).sort().join())).toEqual(Array(4).fill('color,id,name'));
  const all = JSON.stringify(view);
  for (const hidden of ['629712345678', group, other.id, 'Secret', '@example.com']) expect(all).not.toContain(hidden);
  expect(((await tej.get('/bills/' + bill.id)) as BillDetail).links[0]).toMatchObject({ id: link.id, state: 'open', openedAt: expect.any(Number) });
  expect(((await asha.get('/bills/' + bill.id)) as BillDetail).links).toEqual([]);

  await tej.patch('/me', { linksShowUpi: false });
  expect((await open(code)).view.owe).toEqual([{ to: tej.id, amount: 20000 }]);
  await tej.patch('/me', { linksShowUpi: true });
});

it('only people on the bill make links, and only for a guest on it', async () => {
  const make = (u: User, personId: string, billId = bill.id) => u.fails('POST', `/bills/${billId}/links`, { personId });
  expect(await make(stranger, ravi.id)).toMatchObject({ status: 404 });
  expect(await make(tej, asha.id)).toMatchObject({ status: 422 });
  expect(await make(tej, stranger.id)).toMatchObject({ status: 422 });
  const small = await add(tej, input(tej.id, [tej.id, ravi.id], 1000));
  expect(await make(asha, ravi.id, small.id)).toMatchObject({ status: 403 });
  expect(await make(tej, bala.id, small.id)).toMatchObject({ status: 422 });
  await makeLink(asha, bill.id, ravi.id);
});

it('answers for the guest: dispute, question, accept', async () => {
  const { code } = await makeLink(tej, bill.id, ravi.id);
  expect((await answer(code, { reply: 'dispute', version: 1 })).status).toBe(422);
  expect((await answer(code, { reply: 'dispute', text: 'I ate little' })).status).toBe(422);
  const { view } = await answer(code, { reply: 'dispute', text: 'I ate little', version: 1 });
  expect(view.bill!.disputes).toMatchObject([{ by: ravi.id, kind: 'dispute', state: 'open' }]);
  expect(view.comments).toMatchObject([{ by: ravi.id, text: 'I ate little' }]);
  // Set aside, so nothing is asked from them now.
  expect(view.owe).toEqual([]);
  expect((await snap(tej)).actions).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'dispute', billId: bill.id, by: ravi.id })]));

  const old = await answer(code, { reply: 'accept', version: 7 });
  expect(old.status).toBe(409);
  expect(old.view.error!.latest).toBeUndefined();
  const again = await answer(code, { reply: 'accept', version: 1 });
  expect(again.view.bill!.replies[ravi.id]).toBe('accepted');
  expect(again.view.bill!.replies[bala.id]).toBe('waiting');
  expect(((await tej.get('/bills/' + bill.id)) as BillDetail).links[0].repliedAt).toBeGreaterThan(0);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('records "I already paid" as a payment that waits, up to what is owed for this bill', async () => {
  await add(tej, input(tej.id, [tej.id, ravi.id], 100000));
  const { code } = await makeLink(tej, bill.id, ravi.id);
  expect((await answer(code, { reply: 'paid' })).status).toBe(422);
  expect((await answer(code, { reply: 'paid', method: 'upi', amount: 20001 })).status).toBe(422);
  expect((await answer(code, { reply: 'paid', method: 'upi', to: asha.id })).status).toBe(422);
  expect((await answer(code, { reply: 'paid', method: 'upi', to: stranger.id })).status).toBe(422);
  const body = { changeId: uuid(), reply: 'paid', method: 'upi', amount: 15000, to: tej.id };
  const [a] = [await answer(code, body), await answer(code, body)];
  expect(a.view).toMatchObject({ owe: [{ to: tej.id, amount: 5000 }], paid: [{ to: tej.id, amount: 15000, status: 'pending' }] });
  expect((await answer(code, { reply: 'paid', method: 'cash', amount: 5001 })).status).toBe(422);

  const { pending, actions } = await snap(tej);
  const mine = pending.filter(p => p.from === ravi.id);
  expect(mine).toMatchObject([{ status: 'pending', recordedBy: ravi.id, amount: 15000, allocations: [{ scope: group, amount: 15000 }] }]);
  expect(actions.find(x => x.paymentId === mine[0].id)).toMatchObject({ kind: 'payment-asks', by: ravi.id });
  await tej.post(`/payments/${mine[0].id}/decide`, { confirm: true });
  expect((await open(code)).view).toMatchObject({ owe: [{ amount: 5000 }], paid: [{ status: 'confirmed' }] });
  // Two taps on two phones cannot pay the rest twice.
  const both = await Promise.all([1, 2].map(() => answer(code, { reply: 'paid', method: 'cash' })));
  expect(both.map(r => r.status).sort()).toEqual([200, 422]);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('works for a direct bill, and never asks for more than is open between the two', async () => {
  const d = await add(tej, input(tej.id, [tej.id, ravi.id], 10000, { groupId: null }));
  await add(tej, input(ravi.id, [tej.id, ravi.id], 4000, { groupId: null }));
  const { code } = await makeLink(tej, d.id, ravi.id);
  expect((await open(code)).view.owe).toMatchObject([{ to: tej.id, amount: 3000 }]);
  expect((await answer(code, { reply: 'paid', method: 'cash' })).view.paid).toMatchObject([{ amount: 3000 }]);
});

it('stops when cancelled, replaced, expired, or when the bill or the person is gone', async () => {
  const dead = async (code: string) => {
    const [a, b, c] = [await open(code), await answer(code, { reply: 'accept', version: 1 }), await app.raw('GET', `/open/${code}/receipt`, { headers: visitor() })];
    expect([a.status, b.status, c.status]).toEqual([410, 410, 410]);
    return a.view.error!.message;
  };
  const first = await makeLink(tej, bill.id, ravi.id);
  const other = await makeLink(asha, bill.id, ravi.id);
  const second = await makeLink(tej, bill.id, ravi.id);
  const messages = [await dead(first.code)];
  // Only the same person's older link is replaced.
  expect([(await open(other.code)).status, (await open(second.code)).status]).toEqual([200, 200]);

  expect(await asha.fails('POST', `/links/${second.link.id}/cancel`)).toMatchObject({ status: 404 });
  await tej.post(`/links/${second.link.id}/cancel`);
  messages.push(await dead(second.code));
  expect(((await tej.get('/bills/' + bill.id)) as BillDetail).links.map(l => l.state)).toEqual(['cancelled', 'cancelled']);

  await app.db.q("update links set expires_at = now() - interval '1 second' where id = $1", [other.link.id]);
  messages.push(await dead(other.code), await dead('x'.repeat(32)), await dead('nope'));

  const third = await makeLink(tej, bill.id, ravi.id);
  await tej.del('/bills/' + bill.id);
  messages.push(await dead(third.code));
  expect(new Set(messages).size).toBe(1);
  await tej.post(`/bills/${bill.id}/restore`);
  expect((await open(third.code)).status).toBe(200);
  await tej.put('/bills/' + bill.id, { version: 3, reason: 'Ravi was not there', bill: input(tej.id, [tej.id, asha.id, bala.id], 80000) });
  await dead(third.code);
});

it('an answer sent while the link is being cancelled either counts fully or not at all', async () => {
  const { code, link } = await makeLink(tej, bill.id, ravi.id);
  const [a] = await Promise.all([answer(code, { reply: 'accept', version: 1 }), tej.post(`/links/${link.id}/cancel`)]);
  expect([200, 410]).toContain(a.status);
  expect((await answer(code, { reply: 'dispute', text: 'x', version: 1 })).status).toBe(410);
});

it('one link cannot speak for someone else or do another kind of thing', async () => {
  const { code } = await makeLink(tej, bill.id, ravi.id);
  const r = await answer(code, { reply: 'accept', version: 1, personId: bala.id, billId: uuid() });
  expect(r.view.bill!.replies).toMatchObject({ [ravi.id]: 'accepted', [bala.id]: 'waiting' });
  for (const reply of ['confirm', 'reject']) expect((await answer(code, { reply })).status).toBe(422);
  // A link is not a way to sign in.
  for (const path of ['/snapshot', '/bills/' + bill.id, '/payments']) expect((await app.raw('GET', path, { headers: { authorization: code, cookie: 'split=' + code } })).status).toBe(401);
  expect((await app.raw('POST', '/open/' + code, { headers: { origin: 'https://evil.test' }, body: { changeId: uuid(), reply: 'accept', version: 1 } })).status).toBe(403);
});

it('a guest confirms or refuses a payment by link', async () => {
  const b = await add(tej, input(ravi.id, [tej.id, ravi.id], 50000));
  const record = async (amount: number): Promise<Payment> =>
    (await tej.post('/payments', { id: uuid(), payment: { from: tej.id, to: ravi.id, amount, method: 'upi', date: today, upiRef: '629712345678', allocations: [{ scope: group, amount }] } })).payment;
  const link = async (id: string) => (await tej.post(`/payments/${id}/links`)).url.split('/').at(-1) as string;
  // Ravi owes ₹200 for dinner and gets ₹250 for this one.
  expect(b.total).toBe(50000);
  const p = await record(2000);
  const code = await link(p.id);
  const { view } = await open(code);
  expect(view).toMatchObject({ kind: 'payment', you: { id: ravi.id }, payment: { amount: 2000, status: 'pending', from: tej.id } });
  expect(JSON.stringify(view)).not.toMatch(new RegExp(`629712345678|${group}`));
  expect((await answer(code, { reply: 'accept', version: 1 })).status).toBe(422);
  expect((await answer(code, { reply: 'confirm' })).view.payment!.status).toBe('confirmed');
  expect((await answer(code, { reply: 'reject' })).status).toBe(409);
  const news = (await app.db.q('select kind, by_person from activity where person_id = $1 and payment_id = $2', [tej.id, p.id]));
  expect(news).toEqual([{ kind: 'payment-confirmed', by_person: ravi.id }]);

  const q = await record(1000);
  expect(await asha.fails('POST', `/payments/${q.id}/links`)).toMatchObject({ status: 403 });
  expect(await stranger.fails('POST', `/payments/${q.id}/links`)).toMatchObject({ status: 404 });
  expect((await answer(await link(q.id), { reply: 'reject', text: 'Nothing came' })).view.payment!.status).toBe('rejected');
  const r = await record(1000);
  const last = await link(r.id);
  expect((await tej.get(`/payments/${r.id}`)).links).toMatchObject([{ personId: ravi.id, state: 'open' }]);
  await tej.post(`/links/${(await tej.get(`/payments/${r.id}`)).links[0].id}/cancel`);
  expect((await open(last)).status).toBe(410);
  expect((await tej.get(`/payments/${r.id}`)).links[0].state).toBe('cancelled');
  await tej.post(`/payments/${r.id}/cancel`, { reason: 'x' });
  expect((await open(last)).status).toBe(410);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('shows the receipt of its own bill only', async () => {
  const png = new Uint8Array(100).fill(3);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { id } = (await (await app.raw('POST', '/receipts', { cookie: tej.cookie, body: png, headers: { 'x-change-id': uuid() } })).json()) as { id: string };
  const b = await add(tej, input(tej.id, [tej.id, ravi.id], 1000, { receiptId: id }));
  const [a, c] = [await makeLink(tej, b.id, ravi.id), await makeLink(tej, bill.id, ravi.id)];
  const see = (code: string) => app.raw('GET', `/open/${code}/receipt`, { headers: visitor() });
  const r = await see(a.code);
  expect([r.status, r.headers.get('content-type'), r.headers.get('cache-control')]).toEqual([200, 'image/png', 'no-store']);
  expect((await open(a.code)).view.bill!.receiptId).toBe('receipt');
  expect((await see(c.code)).status).toBe(404);
  await tej.post(`/links/${a.link.id}/cancel`);
  expect((await see(a.code)).status).toBe(410);
});

it('sends a guest who joined to the app', async () => {
  const { code } = await makeLink(tej, bill.id, ravi.id);
  const invite = await tej.post('/invites', { personId: ravi.id });
  const real = await app.user('Real Ravi ' + uuid().slice(0, 6));
  await real.post(`/invites/${invite.code}/connect`, { accept: true });
  const { status, view } = await open(code);
  expect(status).toBe(410);
  expect(view.error!.message).toContain('You are on Split now');
  expect((await answer(code, { reply: 'accept', version: 1 })).status).toBe(410);
  expect(await tej.fails('POST', `/bills/${bill.id}/links`, { personId: ravi.id })).toMatchObject({ status: 422 });
  expect(await tej.fails('POST', `/bills/${bill.id}/links`, { personId: real.id })).toMatchObject({ status: 422 });
});

it('gives a new code when the first answer was lost, until the link is used', async () => {
  const body = { changeId: uuid(), personId: ravi.id };
  const [a, b] = [await tej.post(`/bills/${bill.id}/links`, body), await tej.post(`/bills/${bill.id}/links`, body)];
  expect(b.link.id).toBe(a.link.id);
  expect((await open(a.url.split('/').at(-1)!)).status).toBe(410);
  expect((await open(b.url.split('/').at(-1)!)).status).toBe(200);
  expect(await tej.fails('POST', `/bills/${bill.id}/links`, body)).toMatchObject({ status: 409 });
});

it('slows down one address, and one code from many addresses', async () => {
  const { code } = await makeLink(tej, bill.id, ravi.id);
  const one = { 'x-forwarded-for': '99.9.9.9' };
  // How many get through before the first refusal. A new minute may start in between, so up to twice the limit is fine.
  const until = async (go: (i: number) => Promise<number>) => { for (let i = 0; i < 200; i++) if ((await go(i)) === 429) return i; return Infinity; };
  const guesses = await until(async i => (await app.raw('GET', '/open/' + 'y'.repeat(29) + (100 + i), { headers: one })).status);
  expect(guesses).toBeGreaterThanOrEqual(30);
  expect(guesses).toBeLessThanOrEqual(60);
  const many = await until(async () => (await open(code)).status);
  expect(many).toBeGreaterThanOrEqual(60);
  expect(many).toBeLessThanOrEqual(120);
});
