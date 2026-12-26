import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { Bill, BillInput, Group, LinkView, Payment, PaymentInput, Snapshot, Transfer } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { findMismatches, savedPairs } from '../../server/balances';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
const today = new Date().toISOString().slice(0, 10);
beforeAll(async () => { app = await startApp(); });

const snap = (u: User): Promise<Snapshot> => u.get('/snapshot');
const equal = (title: string, total: number, who: string[], payer: string, groupId: string | null): BillInput => ({
  title, total, date: today, category: 'food', groupId, payers: [{ id: payer, amount: total }], participants: who, method: 'equal', input: {}, shares: splitEqually(total, who),
});
const netsOf = (owes: Transfer[], people: string[]) => people.map(p => owes.reduce((n, t) => n + (t.to === p ? t.amount : 0) - (t.from === p ? t.amount : 0), 0));

it('Goa: from the first dinner to everyone settled', async () => {
  const [tej, asha, meera] = [await app.user('Tej'), await app.user('Asha'), await app.user('Meera')];
  for (const u of [asha, meera]) await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [tej.id, u.id]);
  const ravi = (await tej.post('/people', { name: 'Ravi' })).person.id as string;
  const group = uuid();
  await tej.post('/groups', { id: group, name: 'Goa Trip', type: 'travel', memberIds: [asha.id, meera.id, ravi] });
  for (const u of [asha, meera]) await u.post(`/groups/${group}/join`);
  const all = [tej.id, asha.id, meera.id, ravi];
  const goa = async (u: User): Promise<Group> => (await snap(u)).groups.find(g => g.id === group)!;

  // Dinner, ₹500 each. Ravi has no account and does not agree.
  const { bill } = (await tej.post('/bills', { id: uuid(), bill: equal('Dinner', 200000, all, tej.id, group) })) as { bill: Bill };
  expect(Object.values(bill.shares)).toEqual([50000, 50000, 50000, 50000]);
  const { url } = await tej.post(`/bills/${bill.id}/links`, { personId: ravi });
  const code = url.split('/').at(-1);
  const answer = async (body: object) => {
    const r = await app.raw('POST', '/open/' + code, { body: { changeId: uuid(), ...body } });
    expect(r.status).toBe(200);
    return (await r.json()) as LinkView;
  };
  await answer({ reply: 'dispute', text: 'I only had a drink', version: 1 });
  expect(netsOf((await goa(tej)).owes, all)).toEqual([100000, -50000, -50000, 0]);

  // Tej changes Ravi to ₹200, and the others share the difference.
  const shares = { [tej.id]: 60000, [asha.id]: 60000, [meera.id]: 60000, [ravi]: 20000 };
  const fixed = await tej.put('/bills/' + bill.id, { version: 1, reason: 'Ravi only had a drink', bill: { ...equal('Dinner', 200000, all, tej.id, group), method: 'exact', input: { exact: shares }, shares } });
  expect(fixed.bill).toMatchObject({ total: 200000, version: 2, shares });
  const agreed = await answer({ reply: 'accept', version: 2 });
  expect(agreed).toMatchObject({ bill: { replies: { [ravi]: 'accepted' } }, owe: [{ to: tej.id, amount: 20000 }] });
  expect(netsOf((await goa(asha)).owes, all)).toEqual([140000, -60000, -60000, -20000]);

  // The cab, ₹200 each.
  await meera.post('/bills', { id: uuid(), bill: equal('Cab', 80000, all, meera.id, group) });
  const before = await goa(meera);
  expect(netsOf(before.owes, all)).toEqual([120000, -80000, 0, -40000]);
  expect(before.owes).toHaveLength(5);

  // Simplify: five payments become two.
  const { plan } = await tej.get(`/groups/${group}/simplify`);
  expect(plan).toHaveLength(2);
  expect(plan).toEqual(expect.arrayContaining([{ from: asha.id, to: tej.id, amount: 80000 }, { from: ravi, to: tej.id, amount: 40000 }]));
  await tej.post(`/groups/${group}/simplify`, { plan });
  for (const u of [tej, asha, meera]) expect(netsOf((await goa(u)).owes, all)).toEqual([120000, -80000, 0, -40000]);

  // Asha pays by UPI. Nothing moves until Tej confirms.
  const pay = (u: User, from: string, amount: number, method: 'upi' | 'cash') => u.post('/payments', { id: uuid(), payment: { from, to: tej.id, amount, method, date: today, allocations: [{ scope: group, amount }] } });
  const { payment } = (await pay(asha, asha.id, 80000, 'upi')) as { payment: Payment };
  expect(payment.status).toBe('pending');
  expect(netsOf((await goa(tej)).owes, all)).toEqual([120000, -80000, 0, -40000]);
  await tej.post(`/payments/${payment.id}/decide`, { confirm: true });
  expect(netsOf((await goa(asha)).owes, all)).toEqual([40000, 0, 0, -40000]);

  // Ravi pays cash, and Tej writes it down.
  expect((await pay(tej, ravi, 40000, 'cash')).payment.status).toBe('confirmed');
  for (const u of [tej, asha, meera]) {
    const s = await snap(u);
    expect([s.balances, s.pending, s.groups[0].owes]).toEqual([[], [], []]);
  }
  expect(await findMismatches(app.db)).toEqual([]);
});

it('stays exact while many people add, dispute, pay, correct, cancel and simplify at once', async () => {
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const any = <T>(list: T[]): T => list[rand(list.length)];
  const users = await Promise.all(Array.from({ length: 6 }, (_, i) => app.user('Person ' + i)));
  await app.db.q('insert into contacts (owner_id, person_id) select a, b from unnest($1::uuid[]) a, unnest($1::uuid[]) b where a <> b', [users.map(u => u.id)]);
  const group = uuid();
  await users[0].post('/groups', { id: group, name: 'Six', type: 'party', memberIds: users.slice(1).map(u => u.id) });
  await Promise.all(users.slice(1).map(u => u.post(`/groups/${group}/join`)));
  const byId = (id: string) => users.find(u => u.id === id)!;

  const bills = new Map<string, Bill>();
  const payments = new Map<string, Payment>();
  const ok: Record<string, number> = {};
  const some = (must: User) => [...new Set([must.id, ...Array.from({ length: 1 + rand(3) }, () => any(users).id), users[(users.indexOf(must) + 1) % 6].id])];

  const step = async (n: number, only?: string) => {
    const kind = only ?? ['bill', 'pay', 'pay', 'decide', 'decide', 'edit', 'dispute', 'resolve', 'correct', 'cancel', 'simplify', 'undo'][n % 12];
    const u = any(users);
    const bill = any([...bills.values()]);
    const list = [...payments.values()];
    let r: Awaited<ReturnType<User['call']>> | undefined;
    if (kind === 'bill') r = await u.call('POST', '/bills', { id: uuid(), bill: equal('B', 1 + rand(300000), some(u), u.id, rand(3) ? group : null) });
    if (kind === 'edit' && bill) r = await byId(bill.createdBy).call('PUT', '/bills/' + bill.id, { version: bill.version, reason: 'Fix', bill: equal('E', 1 + rand(300000), some(byId(bill.createdBy)), bill.createdBy, bill.groupId) });
    if (kind === 'dispute' && bill) r = await byId(any(bill.participants)).call('POST', `/bills/${bill.id}/reply`, { reply: 'dispute', text: 'Hm', version: bill.version });
    if (kind === 'resolve') {
      const open = [...bills.values()].find(b => b.disputes.some(d => d.state === 'open'));
      if (open) r = await byId(open.createdBy).call('POST', `/bills/${open.id}/resolve`, { disputeId: open.disputes.find(d => d.state === 'open')!.id, text: 'Sorted' });
    }
    if (kind === 'pay') {
      const debt = any((await snap(u)).balances.filter(b => b.from === u.id || b.to === u.id));
      if (debt) {
        const amount = rand(2) ? debt.amount : 1 + rand(debt.amount);
        const payment: PaymentInput = { from: debt.from, to: debt.to, amount, method: 'cash', date: today, allocations: [{ scope: debt.scope, amount }] };
        // The other side may record the same debt at the same moment.
        const [a, b] = await Promise.all([debt.from, debt.to].map(who => byId(who).call('POST', '/payments', { id: uuid(), payment })));
        for (const x of [a, b]) if (x.status === 200) payments.set(x.data.payment.id, x.data.payment);
        expect([200, 422]).toContain(b.status);
        r = a;
      }
    }
    const waiting = list.filter(p => p.status === 'pending');
    if (kind === 'decide' && waiting.length) { const p = any(waiting); r = await byId(p.to).call('POST', `/payments/${p.id}/decide`, { confirm: rand(4) > 0 }); }
    const live = list.filter(p => p.status === 'pending' || p.status === 'confirmed');
    if (kind === 'correct' && live.length) {
      const p = any(live);
      const amount = 1 + rand(p.amount * 2);
      r = await byId(p.recordedBy).call('PUT', '/payments/' + p.id, { version: p.version, reason: 'Fix', payment: { from: p.from, to: p.to, amount, method: 'upi', date: today, allocations: [{ scope: p.allocations[0].scope, amount }] } });
    }
    if (kind === 'cancel' && live.length) { const p = any(live); r = await byId(p.status === 'pending' ? p.recordedBy : p.to).call('POST', `/payments/${p.id}/cancel`, { reason: 'No' }); }
    if (kind === 'simplify') r = await users[0].call('POST', `/groups/${group}/simplify`, { plan: (await users[0].get(`/groups/${group}/simplify`)).plan });
    if (kind === 'undo') r = await users[0].call('POST', `/groups/${group}/simplify/undo`);
    if (!r) return;
    expect([200, 403, 404, 409, 422], `${kind} ${JSON.stringify(r.data)}`).toContain(r.status);
    if (r.status === 200) ok[kind] = (ok[kind] ?? 0) + 1;
    const { bill: b, payment: p } = r.status === 200 ? r.data : { bill: undefined, payment: undefined };
    if (b) bills.set(b.id, b);
    if (p) payments.set(p.id, p);
    const latest = r.data.error?.latest;
    if (latest?.participants) bills.set(latest.id, latest);
    if (latest?.allocations) payments.set(latest.id, latest);
  };
  const check = async () => {
    expect(await findMismatches(app.db)).toEqual([]);
    for (const scope of [group, 'direct']) expect(netsOf(await savedPairs(app.db, scope), users.map(u => u.id)).reduce((a, b) => a + b, 0)).toBe(0);
    const seen = (await Promise.all(users.map(snap))).map(s => JSON.stringify(s.groups[0].owes));
    expect(new Set(seen).size).toBe(1);
  };
  for (let n = 0; n < 360; n += 5) {
    await Promise.all([0, 1, 2, 3, 4].map(i => step(n + i)));
    // In the crowd a payment nearly always gets in before an undo, so now and then these three run in a row.
    if (n % 30 === 25) for (const kind of ['bill', 'simplify', 'undo']) await step(n, kind);
    if (n % 90 === 85) await check();
  }
  await check();
  // The test means nothing if most actions were refused.
  for (const k of ['bill', 'pay', 'decide', 'edit', 'dispute', 'correct', 'cancel', 'simplify', 'undo']) expect(ok[k], k + JSON.stringify(ok)).toBeGreaterThan(0);

  // Everyone settles, and every balance ends at zero.
  for (const p of (await Promise.all(users.map(snap))).flatMap(s => s.pending)) await byId(p.to).call('POST', `/payments/${p.id}/decide`, { confirm: false });
  for (const scope of [group, 'direct']) for (const t of await savedPairs(app.db, scope)) {
    await byId(t.to).post('/payments', { id: uuid(), payment: { ...t, method: 'cash', date: today, allocations: [{ scope, amount: t.amount }] } });
  }
  expect([await savedPairs(app.db, group), await savedPairs(app.db, 'direct'), await findMismatches(app.db)]).toEqual([[], [], []]);
}, 120000);
