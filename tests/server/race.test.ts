import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { Bill, BillInput, Snapshot } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { findMismatches, savedPairs } from '../../server/balances';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let users: User[];
const group = uuid();

// Repeatable random numbers, so a failure can be reproduced.
let seed = 42;
const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
const some = (must: User): string[] => [...new Set([must.id, ...Array.from({ length: 1 + rand(5) }, () => users[rand(users.length)].id), users[(users.indexOf(must) + 1) % users.length].id])];
const input = (who: string[], total: number, groupId: string | null, payer: string): BillInput => ({
  title: 'Bill ' + total, total, date: '2026-12-01', category: 'food', groupId, payers: [{ id: payer, amount: total }], participants: who, method: 'equal', input: {}, shares: splitEqually(total, who),
});

async function check() {
  expect(await findMismatches(app.db)).toEqual([]);
  const nets: Record<string, number> = {};
  for (const t of await savedPairs(app.db, group)) { nets[t.to] = (nets[t.to] ?? 0) + t.amount; nets[t.from] = (nets[t.from] ?? 0) - t.amount; }
  expect(Object.values(nets).reduce((a, b) => a + b, 0)).toBe(0);
  const seen: Snapshot[] = await Promise.all(users.map(u => u.get('/snapshot')));
  const owes = seen.map(s => JSON.stringify(s.groups[0].owes));
  expect(new Set(owes).size).toBe(1);
  for (const [i, s] of seen.entries()) {
    const mine = s.groups[0].owes.filter(t => t.from === users[i].id || t.to === users[i].id);
    expect(s.balances.filter(b => b.scope === group).length).toBe(mine.length);
  }
}

beforeAll(async () => {
  app = await startApp();
  users = await Promise.all(Array.from({ length: 10 }, (_, i) => app.user('User ' + i)));
  await app.db.q('insert into contacts (owner_id, person_id) select a, b from unnest($1::uuid[]) a, unnest($1::uuid[]) b where a <> b', [users.map(u => u.id)]);
  await users[0].post('/groups', { id: group, name: 'Ten', type: 'party', memberIds: users.slice(1).map(u => u.id) });
  await Promise.all(users.slice(1).map(u => u.post(`/groups/${group}/join`)));
}, 60000);

it('ten people adding, editing and answering in one group at once all see the same balances', async () => {
  const all = users.map(u => u.id);
  const made: Bill[] = await Promise.all(users.map(async (u, i) => (await u.post('/bills', { id: uuid(), bill: input(all, 10007 + i, group, u.id) })).bill));
  const got = await Promise.all(users.flatMap((u, i) => {
    const [own, other] = [made[i], made[(i + 1) % 10]];
    return [
      u.call('PUT', '/bills/' + own.id, { version: 1, reason: 'Fix', bill: input(all.slice(0, 5 + (i % 5)), 20011 + i, group, u.id) }),
      u.call('POST', `/bills/${other.id}/reply`, { reply: i % 2 ? 'accept' : 'dispute', text: 'Hm', version: 1 }),
      u.call('POST', '/bills', { id: uuid(), bill: input(all, 5003 + i, group, u.id) }),
    ];
  }));
  // An answer may lose to an edit, or the edit may have taken that person off the bill. Nothing may break.
  expect(got.map(r => r.status).filter(s => ![200, 403, 404, 409].includes(s))).toEqual([]);
  expect(got.filter((_, i) => i % 3 !== 1).every(r => r.status === 200)).toBe(true);
  await check();
}, 60000);

it('stays exact through 150 random actions, five at a time', async () => {
  const bills = new Map<string, Bill>();
  const ok: Record<string, number> = {};
  const step = async (n: number) => {
    const u = users[rand(10)];
    const known = [...bills.values()];
    const bill = known[rand(known.length || 1)];
    const maker = bill && users.find(x => x.id === bill.createdBy)!;
    const kind = !bill || n % 4 === 0 ? 'add' : ['edit', 'delete', 'restore', 'dispute', 'dispute', 'resolve', 'accept'][rand(7)];
    const call = (): ReturnType<User['call']> => {
      if (kind === 'add') return u.call('POST', '/bills', { id: uuid(), bill: input(some(u), 1 + rand(500000), rand(2) ? group : null, u.id) });
      const at = '/bills/' + bill.id;
      if (kind === 'edit') return maker.call('PUT', at, { version: bill.version, reason: 'Fix', bill: input(some(maker), 1 + rand(500000), bill.groupId, maker.id) });
      if (kind === 'delete') return maker.call('DELETE', at);
      if (kind === 'restore') return maker.call('POST', at + '/restore');
      const answers = bill.participants[rand(bill.participants.length)];
      const who = users.find(x => x.id === answers)!;
      const open = bill.disputes.find(d => d.state === 'open');
      if (kind === 'resolve' && open) return maker.call('POST', at + '/resolve', { disputeId: open.id, text: 'Sorted' });
      return who.call('POST', at + '/reply', { reply: kind === 'dispute' ? 'dispute' : 'accept', text: 'Look', version: bill.version });
    };
    const r = await call();
    expect([200, 403, 404, 409, 422], `${kind} ${JSON.stringify(r.data)}`).toContain(r.status);
    if (r.status === 200) { bills.set(r.data.bill.id, r.data.bill); ok[kind] = (ok[kind] ?? 0) + 1; }
    else if (r.status === 409) bills.set(r.data.error.latest.id, r.data.error.latest);
  };
  for (let n = 0; n < 150; n += 5) {
    await Promise.all([0, 1, 2, 3, 4].map(i => step(n + i)));
    if (n % 50 === 45) await check();
  }
  // The test means nothing if most actions were refused.
  for (const k of ['add', 'edit', 'delete', 'restore', 'dispute', 'accept']) expect(ok[k], k).toBeGreaterThan(0);
  await check();
}, 60000);
