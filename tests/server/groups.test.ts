import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { BillInput } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let owner: User, a: User, b: User, stranger: User;
const know = (x: User, y: User) => app.db.q('insert into contacts (owner_id, person_id) values ($1, $2) on conflict do nothing', [x.id, y.id]);
const make = async (members: User[]) => { const id = uuid(); await owner.post('/groups', { id, name: 'Flat', type: 'home', memberIds: members.map(m => m.id) }); return id; };
const bill = (groupId: string, who: User[], payer: User): BillInput => ({
  title: 'Gas', total: 1000, date: '2026-12-01', category: 'home', groupId, payers: [{ id: payer.id, amount: 1000 }], participants: who.map(u => u.id), method: 'equal', input: {}, shares: splitEqually(1000, who.map(u => u.id)),
});

beforeAll(async () => {
  app = await startApp();
  [owner, a, b, stranger] = [await app.user('Owner'), await app.user('Anu'), await app.user('Bala'), await app.user('Stranger')];
  await know(owner, a); await know(owner, b);
});

it('needs someone else, and only people you know who have not blocked you', async () => {
  const group = (memberIds: string[]) => ({ id: uuid(), name: 'X', type: 'home', memberIds });
  for (const m of [[], [owner.id], [stranger.id], [uuid()]]) expect((await owner.fails('POST', '/groups', group(m))).status).toBe(422);
  await app.db.q('insert into blocks (by_person, person_id) values ($1, $2)', [a.id, owner.id]);
  expect((await owner.fails('POST', '/groups', group([a.id]))).status).toBe(403);
  await app.db.q('delete from blocks');
});

it('invites, joins, and passes on ownership only to someone who has joined', async () => {
  const id = await make([a, b]);
  const invite = async (u: User) => (await u.get('/snapshot')).actions.filter((x: { groupId: string }) => x.groupId === id).length;
  expect(await invite(a)).toBe(1);
  await a.post(`/groups/${id}/join`);
  expect(await invite(a)).toBe(0);
  expect((await owner.fails('POST', `/groups/${id}/owner`, { personId: b.id })).status).toBe(422);
  expect((await owner.post(`/groups/${id}/owner`, { personId: a.id })).group.ownerId).toBe(a.id);
  await owner.post(`/groups/${id}/leave`);
  expect((await a.patch('/groups/' + id, { version: 2, name: 'New' })).group).toMatchObject({ name: 'New', version: 3 });
  expect(await a.fails('PATCH', '/groups/' + id, { version: 2, name: 'Old' })).toMatchObject({ status: 409, latest: { name: 'New' } });
});

it('an archived group takes no new bills, but old ones can be fixed', async () => {
  const id = await make([a]);
  const billId = uuid();
  await owner.post('/bills', { id: billId, bill: bill(id, [owner, a], owner) });
  await owner.post(`/groups/${id}/archive`);
  expect((await owner.fails('POST', '/bills', { id: uuid(), bill: bill(id, [owner, a], owner) })).message).toContain('archived');
  await owner.put('/bills/' + billId, { version: 1, reason: 'Name', bill: { ...bill(id, [owner, a], owner), title: 'Gas and water' } });
});

it('keeps someone in the group while a payment waits or a dispute is open', async () => {
  const id = await make([a, b]);
  const pay = uuid();
  await app.db.q("insert into payments (id, from_person, to_person, amount, method, date, status, recorded_by) values ($1, $2, $3, 100, 'cash', '2026-12-01', 'pending', $2)", [pay, a.id, owner.id]);
  await app.db.q('insert into payment_parts values ($1, $2, $3, 100)', [pay, id, id]);
  expect((await a.fails('POST', `/groups/${id}/leave`)).message).toContain('payment');
  expect((await owner.fails('POST', `/groups/${id}/delete`)).message).toContain('payment');
  await app.db.q("update payments set status = 'cancelled' where id = $1", [pay]);

  const billId = uuid();
  await owner.post('/bills', { id: billId, bill: bill(id, [owner, b], owner) });
  await b.post(`/bills/${billId}/reply`, { reply: 'dispute', text: 'Not me', version: 1 });
  // The balance looks like zero, but the dispute could bring it back.
  expect((await b.fails('POST', `/groups/${id}/leave`)).message).toContain('dispute');
  expect((await owner.fails('POST', `/groups/${id}/delete`)).message).toContain('dispute');
  await a.post(`/groups/${id}/leave`);
});
