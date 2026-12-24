import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { Bill, BillDetail, BillInput, Snapshot } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { findMismatches } from '../../server/balances';
import { startApp, type App } from './helpers';

/** Independent security review. A failing test here shows an open problem; a passing one guards something that was checked. */

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let asha: User, bala: User, chitra: User, dev: User;

const input = (who: string[], total: number, payer: string, more: Partial<BillInput> = {}): BillInput => ({
  title: 'Dinner', total, date: '2026-12-01', category: 'food', groupId: null, payers: [{ id: payer, amount: total }], participants: who, method: 'equal', input: {}, shares: splitEqually(total, who), ...more,
});
const addBill = async (u: User, bill: BillInput): Promise<Bill> => (await u.post('/bills', { id: uuid(), bill })).bill;
const guest = async (u: User, name: string): Promise<string> => (await u.post('/people', { name })).person.id;
async function makeGroup(owner: User, members: User[], guests: string[] = []) {
  const id = uuid();
  await owner.post('/groups', { id, name: 'Trip', type: 'travel', memberIds: [...members.map(m => m.id), ...guests] });
  for (const m of members) await m.post(`/groups/${id}/join`);
  return id;
}
const codeOf = (url: string) => url.split('/').at(-1)!;
const count = async (sql: string) => (await app.db.one(sql))!.n as number;

beforeAll(async () => {
  app = await startApp();
  [asha, bala, chitra, dev] = [await app.user('Asha'), await app.user('Bala'), await app.user('Chitra'), await app.user('Dev')];
  const all = [asha, bala, chitra, dev].map(u => u.id);
  await app.db.q('insert into contacts (owner_id, person_id) select a, b from unnest($1::uuid[]) a, unnest($1::uuid[]) b where a <> b', [all]);
}, 60000);

/* ---------- strangers writing to the database ---------- */

it('a stranger sending broken addresses does not fill the database', async () => {
  const before = await count("select count(*) n from app_events where name = 'save-failed'");
  for (let i = 0; i < 100; i++) await app.raw('POST', '/bills/%/reply', { headers: { origin: 'https://evil.test' } });
  expect(await count("select count(*) n from app_events where name = 'save-failed'") - before).toBe(0);
});

it('a stranger sending "Origin: null" is refused plainly, and writes nothing', async () => {
  const before = await count("select count(*) n from app_events where name = 'save-failed'");
  const seen = new Set<number>();
  for (let i = 0; i < 100; i++) seen.add((await app.raw('POST', '/bills', { headers: { origin: 'null' }, body: {} })).status);
  expect([...seen]).toEqual([403]);
  expect(await count("select count(*) n from app_events where name = 'save-failed'") - before).toBe(0);
});

it('asking for changes writes nothing when nothing changed', async () => {
  const total = () => count("select coalesce(sum(count), 0) n from rate_limits where key like '%/changes/%'");
  const { rev } = (await asha.get('/snapshot')) as Snapshot;
  const before = await total();
  for (let i = 0; i < 5; i++) await asha.get('/changes?since=' + rev);
  expect(await total() - before).toBe(0);
});

/* ---------- access that outlives its reason ---------- */

it('a bill link stops when the person who made it may no longer see the bill', async () => {
  const g = await guest(asha, 'Gita');
  const bill = await addBill(asha, input([asha.id, bala.id, g], 9000, asha.id));
  const { url } = await bala.post(`/bills/${bill.id}/links`, { personId: g });
  await asha.put('/bills/' + bill.id, { version: 1, reason: 'Bala was not there', bill: input([asha.id, g], 9000, asha.id, { note: 'Private note' }) });
  expect((await bala.fails('GET', '/bills/' + bill.id)).status).toBe(404);

  const r = await app.raw('GET', '/open/' + codeOf(url));
  expect(r.status, 'the removed person still reads the bill through their own link').toBe(410);
});

it('a removed member cannot come back with an old group invite', async () => {
  const id = await makeGroup(asha, [bala]);
  const invite = await asha.post('/invites', { groupId: id });
  // Added in the app meanwhile, so the invite is never used.
  await asha.post(`/groups/${id}/members`, { add: [chitra.id] });
  await chitra.post(`/groups/${id}/join`);
  await asha.post(`/groups/${id}/members`, { remove: chitra.id });
  expect((await chitra.fails('GET', `/groups/${id}/simplify`)).status).toBe(404);

  await chitra.call('POST', `/invites/${invite.code}/connect`, { accept: true });
  expect((await chitra.call('GET', `/groups/${id}/simplify`)).status).toBe(404);
});

it('a member who is not the owner cannot bring someone in after the owner took them out', async () => {
  const g = await guest(bala, 'Dev from work');
  await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [asha.id, g]);
  const id = await makeGroup(asha, [bala], [g]);
  const invite = await bala.post('/invites', { personId: g, groupId: id });
  await asha.post(`/groups/${id}/members`, { remove: g });
  await dev.call('POST', `/invites/${invite.code}/connect`, { accept: true });
  expect((await dev.call('GET', `/groups/${id}/simplify`)).status).toBe(404);
});

it('the UPI reference of a receipt is only for people on the bill', async () => {
  const id = await makeGroup(asha, [bala, chitra]);
  const bill = await addBill(asha, input([asha.id, bala.id], 5000, asha.id, { groupId: id, upiRef: '123456789012' }));
  expect(((await bala.get('/bills/' + bill.id)) as BillDetail).bill.upiRef).toBe('123456789012');
  expect(((await chitra.get('/bills/' + bill.id)) as BillDetail).bill.upiRef).toBeUndefined();
});

/* ---------- saves that can never succeed ---------- */

it('saves a long comment or dispute with an emoji where the alert text is cut', async () => {
  const bill = await addBill(asha, input([asha.id, bala.id], 4000, asha.id));
  const text = 'a'.repeat(138) + '😀 and some more words';
  expect((await bala.call('POST', `/bills/${bill.id}/comments`, { text })).status).toBe(200);
  expect((await bala.call('POST', `/bills/${bill.id}/reply`, { reply: 'dispute', text, version: 1 })).status).toBe(200);
});

it('a made-up page mark is refused, not a server error', async () => {
  const before = Buffer.from(JSON.stringify(['x', 'y', uuid()])).toString('base64url');
  expect((await asha.call('GET', '/bills?before=' + before)).status).toBe(422);
  expect((await asha.call('GET', '/payments?before=' + before)).status).toBe(422);
  expect((await asha.call('GET', '/bills?month=0000-01')).status).toBeLessThan(500);
});

/* ---------- money ---------- */

it('undoing a plan never gives a balance to someone who left while it was in force', async () => {
  const id = await makeGroup(asha, [bala, chitra]);
  // Chitra owes Bala, Bala owes Asha. The plan lets Chitra pay Asha, so Bala is clear and may leave.
  await addBill(asha, input([bala.id], 10000, asha.id, { groupId: id }));
  await addBill(bala, input([chitra.id], 10000, bala.id, { groupId: id }));
  const { plan } = await asha.get(`/groups/${id}/simplify`);
  expect(plan).toEqual([{ from: chitra.id, to: asha.id, amount: 10000 }]);
  await asha.post(`/groups/${id}/simplify`, { plan });
  await bala.post(`/groups/${id}/leave`);
  await asha.call('POST', `/groups/${id}/simplify/undo`);
  const mine = ((await bala.get('/snapshot')) as Snapshot).balances.filter(b => b.scope === id);
  expect(mine).toEqual([]);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('two payments, an edit, a dispute and a delete at the same moment leave exact balances', async () => {
  for (let i = 0; i < 5; i++) {
    const bill = await addBill(asha, input([asha.id, bala.id, chitra.id], 30001, asha.id));
    const pay = (u: User, amount: number) => u.call('POST', '/payments', { id: uuid(), payment: { from: bala.id, to: asha.id, amount, method: 'cash', date: '2026-12-02', allocations: [{ scope: 'direct', amount }] } });
    const got = await Promise.all([
      pay(asha, 10000), pay(bala, 10000),
      asha.call('PUT', '/bills/' + bill.id, { version: 1, reason: 'Fix', bill: input([asha.id, bala.id], 20001, asha.id) }),
      chitra.call('POST', `/bills/${bill.id}/reply`, { reply: 'dispute', text: 'No', version: 1 }),
      asha.call('DELETE', '/bills/' + bill.id),
    ]);
    expect(got.map(r => r.status).filter(s => s >= 500)).toEqual([]);
    expect(await findMismatches(app.db)).toEqual([]);
  }
});

it('amounts at the limit still add up, and past it are refused', async () => {
  const people = [asha.id, bala.id, chitra.id];
  const max = 999_999_900;
  expect((await addBill(asha, input(people, max, asha.id))).total).toBe(max);
  for (const total of [max + 1, 0, -100, 1.5]) expect((await asha.call('POST', '/bills', { id: uuid(), bill: input(people, total, asha.id) })).status).toBe(422);
  expect(await findMismatches(app.db)).toEqual([]);
});

/* ---------- things that were checked and are right ---------- */

it('odd keys in the split are refused and change nothing for others', async () => {
  const body = JSON.stringify({ changeId: uuid(), id: uuid(), bill: input([asha.id, bala.id], 1000, asha.id) }).replace('"input":{}', '"input":{"exact":{"__proto__":{"x":1},"constructor":5}}');
  const r = await app.raw('POST', '/bills', { cookie: asha.cookie, body: new TextEncoder().encode(body) });
  expect(r.status).toBe(422);
  expect(({} as { x?: number }).x).toBeUndefined();
});

it('a change ID used on another route gives no access to anything', async () => {
  const changeId = uuid();
  await asha.post('/people', { changeId, name: 'Someone' });
  const bill = await addBill(asha, input([asha.id, await guest(asha, 'Gauri')], 1000, asha.id));
  const g = bill.participants[1];
  expect((await asha.call('POST', `/bills/${bill.id}/links`, { changeId, personId: g })).status).toBe(409);
  expect((await bala.call('POST', '/people', { changeId, name: 'x' })).status).toBe(403);
});

it('a session cookie sent by someone before signing in is never taken over', async () => {
  const mine = 'split=' + 'A'.repeat(32);
  const r = await app.raw('POST', '/session', { cookie: mine, body: { test: { email: asha.email, name: 'Asha' } } });
  expect(r.status).toBe(200);
  expect(r.headers.getSetCookie()[0]).not.toContain('A'.repeat(32));
  expect((await app.raw('GET', '/snapshot', { cookie: mine })).status).toBe(401);
});
