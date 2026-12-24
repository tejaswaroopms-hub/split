import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import type { ActivityItem, Person } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { findMismatches, savedPairs } from '../../server/balances';
import { assertNotBlocked } from '../../server/blocks';
import { change } from '../../server/change';
import { emailHash } from '../../server/ids';
import { visiblePeople } from '../../server/visible';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let tej: User, asha: User, meera: User;
let n = 0;
beforeAll(async () => { app = await startApp(); });
// Fresh people for every test, so nothing leaks from one to the next.
beforeEach(async () => {
  n++;
  [tej, asha, meera] = [await app.user(`Tej ${n}`), await app.user(`Asha ${n}`), await app.user(`Meera ${n}`)];
});

const bill = (by: string, group: string | null, total: number, payer: string, who: string[]) => change(by, uuid(), async tx => {
  await tx.lock({ groups: [group], people: group ? [] : [...who, payer] });
  const id = uuid();
  const shares = splitEqually(total, who);
  await tx.q("insert into bills (id, group_id, title, total, date, category, method, created_by, input) values ($1,$2,'Dinner',$3,'2026-12-01','food','equal',$4,$5)", [id, group, total, by, { fixed: who }]);
  await tx.q('insert into bill_payers values ($1,$2,$3,0)', [id, payer, total]);
  for (const [i, p] of who.entries()) await tx.q('insert into bill_shares (bill_id, person_id, amount, position) values ($1,$2,$3,$4)', [id, p, shares[p], i]);
  await tx.q("insert into bill_history (id, bill_id, version, by_person, what, after) values ($1,$2,1,$3,'created',$4)", [uuid(), id, by, { participants: who, shares }]);
  return { id };
});
async function group(owner: string, members: string[], status = 'active') {
  const id = uuid();
  await app.db.q("insert into groups (id, name, type, owner_id, created_by) values ($1, 'Goa', 'travel', $2, $2)", [id, owner]);
  for (const m of [owner, ...members]) await app.db.q('insert into group_members (group_id, person_id, status) values ($1, $2, $3)', [id, m, m === owner ? 'active' : status]);
  return id;
}
const guest = async (u: User, name = 'Ravi', extra = {}) => (await u.post('/people', { name, ...extra })).person as Person;
const owes = async (scope: string, from: string, to: string) => (await savedPairs(app.db, scope)).find(t => t.from === from && t.to === to)?.amount ?? 0;

it('adds and renames own guests only', async () => {
  const g = await guest(tej, '  Ravi \u202e K\u0000 ');
  expect(g).toMatchObject({ name: 'Ravi K', kind: 'guest', friend: true, mine: true });
  expect((await tej.patch('/people/' + g.id, { name: 'Ravi' })).person.name).toBe('Ravi');
  expect(await asha.fails('PATCH', '/people/' + g.id, { name: 'X' })).toMatchObject({ status: 404 });
  await bill(tej.id, null, 1000, tej.id, [tej.id, asha.id, g.id]);
  expect(await asha.fails('PATCH', '/people/' + g.id, { name: 'X' })).toMatchObject({ status: 403 });
  expect(await tej.fails('POST', '/people', { name: ' \u200b ' })).toMatchObject({ status: 422, field: 'name' });
});

it('shows only people you share something with, and a UPI ID only for those', async () => {
  await asha.patch('/me', { upi: 'asha@okhdfc' });
  expect(await visiblePeople(app.db, tej.id)).toEqual([]);
  await tej.post(`/people/${asha.id}/add`);
  expect(await visiblePeople(app.db, tej.id)).toMatchObject([{ id: asha.id, friend: true, upi: undefined }]);
  const goa = await group(tej.id, [asha.id, meera.id], 'invited');
  expect((await visiblePeople(app.db, tej.id, asha.id))[0].upi).toBeUndefined();
  await app.db.q("update group_members set status = 'active' where group_id = $1", [goa]);
  expect((await visiblePeople(app.db, tej.id, asha.id))[0].upi).toBe('asha@okhdfc');
  expect((await visiblePeople(app.db, asha.id)).map(p => p.id).sort()).toEqual([tej.id, meera.id].sort());
});

it('finds only findable people, never people who blocked you, and stores no hashes', async () => {
  const find = async () => (await tej.post('/people/match', { hashes: [emailHash(asha.email), emailHash(tej.email), 'a'.repeat(64)] })).found;
  expect(await find()).toMatchObject([{ hash: emailHash(asha.email), person: { id: asha.id, kind: 'user' } }]);
  await asha.patch('/me', { findable: false });
  expect(await find()).toEqual([]);
  expect(await tej.fails('POST', `/people/${asha.id}/add`)).toMatchObject({ status: 404 });
  await asha.patch('/me', { findable: true });
  expect(await find()).toHaveLength(1);
  await tej.post(`/people/${asha.id}/add`);
  await asha.post(`/people/${tej.id}/add`);
  await asha.post(`/people/${tej.id}/block`, { on: true });
  expect(await find()).toEqual([]);
  expect(await app.db.one("select 1 from rate_limits where key like '%' || $1 || '%'", [emailHash(asha.email)])).toBeNull();
});

it('limits how many emails can be checked in a day', async () => {
  const many = (k: number, size = 200) => Array.from({ length: size }, (_, i) => emailHash(`${n}-${k}-${i}@x.in`));
  expect(await tej.fails('POST', '/people/match', { hashes: many(0, 201) })).toMatchObject({ status: 422 });
  for (let k = 0; k < 5; k++) await tej.post('/people/match', { hashes: many(k) });
  expect(await tej.fails('POST', '/people/match', { hashes: many(9, 1) })).toMatchObject({ status: 429 });
  await asha.post('/people/match', { hashes: many(9, 1) });
});

it('blocking is private and stops the other person from adding you', async () => {
  await group(tej.id, [asha.id]);
  const before = await visiblePeople(app.db, tej.id);
  await asha.post(`/people/${tej.id}/block`, { on: true });
  expect(await visiblePeople(app.db, tej.id)).toEqual(before);
  expect((await visiblePeople(app.db, asha.id))[0].blocked).toBe(true);
  await expect(assertNotBlocked(app.db, tej.id, [meera.id, asha.id])).rejects.toMatchObject({ code: 'not-allowed', message: 'You cannot add this person' });
  await assertNotBlocked(app.db, asha.id, [tej.id]);
  expect(await tej.fails('POST', `/people/${asha.id}/add`)).toMatchObject({ status: 403, message: 'You cannot add this person' });
  await asha.post(`/people/${tej.id}/block`, { on: false });
  await assertNotBlocked(app.db, tej.id, [asha.id]);
  expect(await meera.fails('POST', `/people/${tej.id}/block`, { on: true })).toMatchObject({ status: 404 });
});

it('a report reaches the owner', async () => {
  const owner = await app.user('Owner');
  await group(tej.id, [asha.id]);
  await tej.post(`/people/${asha.id}/report`, { reason: 'False bills' });
  const { items } = (await owner.get('/activity')) as { items: ActivityItem[] };
  expect(items.find(i => i.by === tej.id)).toMatchObject({ kind: 'report', data: { personId: asha.id, reason: 'False bills' } });
  expect(await tej.fails('POST', `/people/${meera.id}/report`, { reason: 'x' })).toMatchObject({ status: 404 });
});

it('an invite says nothing about money', async () => {
  const g = await guest(tej);
  await bill(tej.id, null, 123400, tej.id, [tej.id, g.id]);
  const i = await tej.post('/invites', { personId: g.id });
  expect(i.url).toBe('http://split.test/#/invite/' + i.code);
  expect(await app.client().get('/invites/' + i.code)).toEqual({ fromName: tej.me.name, personName: 'Ravi', billCount: 1 });
  expect(await app.client().fails('GET', '/invites/' + 'x'.repeat(32))).toMatchObject({ status: 404 });
  expect(await asha.fails('POST', '/invites', { personId: g.id })).toMatchObject({ status: 404 });
  await app.db.q("update invites set expires_at = now() - interval '1 day' where person_id = $1", [g.id]);
  expect(await app.client().fails('GET', '/invites/' + i.code)).toMatchObject({ status: 410 });
});

it('sending the same invite again gives one invite and a working code', async () => {
  const changeId = uuid();
  await tej.post('/invites', { changeId });
  const again = await tej.post('/invites', { changeId });
  await app.client().get('/invites/' + again.code);
  expect((await app.db.one('select count(*) n from invites where from_person = $1', [tej.id]))!.n).toBe(1);
  expect(await app.db.one("select 1 from changes where response::text like '%' || $1 || '%'", [again.code])).toBeNull();
});

it('connecting moves every record and balance from the guest to the friend', async () => {
  const g = await guest(tej, 'Ravi', { emailHash: emailHash(asha.email) });
  const goa = await group(tej.id, [g.id, meera.id]);
  const direct = await bill(tej.id, null, 30000, tej.id, [tej.id, meera.id, g.id]);
  const inGroup = await bill(tej.id, goa, 20000, meera.id, [g.id, meera.id]);
  await bill(tej.id, null, 5000, asha.id, [tej.id, asha.id]);
  await change(tej.id, uuid(), async tx => {
    await tx.lock({ people: [tej.id, g.id] });
    const id = uuid();
    await tx.q("insert into payments (id, from_person, to_person, amount, method, date, status, recorded_by) values ($1,$2,$3,4000,'cash','2026-12-02','confirmed',$3)", [id, g.id, tej.id]);
    await tx.q("insert into payment_parts values ($1, 'direct', null, 4000)", [id]);
  });
  expect(await owes('direct', g.id, tej.id)).toBe(6000);

  const i = await tej.post('/invites', { personId: g.id });
  expect(await meera.fails('POST', `/invites/${i.code}/connect`, { accept: true })).toMatchObject({ status: 403 });
  await asha.post(`/invites/${i.code}/connect`, { accept: true });

  expect(await owes('direct', asha.id, tej.id)).toBe(6000 - 2500);
  expect(await owes(goa, asha.id, meera.id)).toBe(10000);
  expect(await findMismatches(app.db)).toEqual([]);
  for (const [table, column] of [['bill_shares', 'person_id'], ['payments', 'from_person'], ['group_members', 'person_id'], ['balances', 'a'], ['balances', 'b'], ['contacts', 'person_id']])
    expect(await app.db.one(`select 1 from ${table} where ${column} = $1`, [g.id])).toBeNull();
  expect((await app.db.one('select merged_into from people where id = $1', [g.id]))!.merged_into).toBe(asha.id);
  const saved = await app.db.q('select b.version, b.input::text || h.after::text t from bills b join bill_history h on h.bill_id = b.id where b.id = any($1)', [[direct.id, inGroup.id]]);
  expect(saved).toHaveLength(2);
  for (const s of saved) { expect(s.version).toBe(2); expect(s.t).toContain(asha.id); expect(s.t).not.toContain(g.id); }
  const { items } = (await tej.get('/activity')) as { items: ActivityItem[] };
  expect(items[0]).toMatchObject({ kind: 'friend-joined', by: asha.id, data: { connected: 1 } });
  expect((await visiblePeople(app.db, tej.id, asha.id))[0].friend).toBe(true);
  expect((await visiblePeople(app.db, asha.id, tej.id))[0].friend).toBe(true);
  // One code, one use.
  expect(await meera.fails('POST', `/invites/${i.code}/connect`, { accept: true })).toMatchObject({ status: 410 });
  expect(await app.client().fails('GET', '/invites/' + i.code)).toMatchObject({ status: 410 });
});

it('refuses to connect when both are on one bill, and changes nothing', async () => {
  const g = await guest(tej);
  await bill(tej.id, null, 3000, tej.id, [tej.id, asha.id, g.id]);
  const i = await tej.post('/invites', { personId: g.id });
  expect(await asha.fails('POST', `/invites/${i.code}/connect`, { accept: true })).toMatchObject({ status: 422 });
  expect(await owes('direct', g.id, tej.id)).toBe(1000);
  // Saying no still works, and makes them friends.
  await asha.post(`/invites/${i.code}/connect`, { accept: false });
  expect(await owes('direct', g.id, tej.id)).toBe(1000);
  expect((await visiblePeople(app.db, tej.id, asha.id))[0].friend).toBe(true);
});

it('joins two members of one group into one, also with a Simplify plan between them', async () => {
  const g = await guest(tej);
  const goa = await group(tej.id, [g.id, asha.id, meera.id]);
  await bill(tej.id, goa, 1000, tej.id, [g.id]);
  await bill(tej.id, goa, 1000, meera.id, [asha.id]);
  // An applied plan where the guest and the account owe each other.
  const entries = [{ from: g.id, to: asha.id, amount: 300 }, { from: asha.id, to: tej.id, amount: 300 }, { from: tej.id, to: g.id, amount: 300 }];
  await app.db.q('insert into simplify_plans (id, group_id, transfers, entries, applied_by) values ($1, $2, $3, $3, $4)', [uuid(), goa, JSON.stringify(entries), tej.id]);
  const i = await tej.post('/invites', { personId: g.id });
  await asha.post(`/invites/${i.code}/connect`, { accept: true });
  expect(await owes(goa, asha.id, tej.id)).toBe(1000);
  expect(await owes(goa, asha.id, meera.id)).toBe(1000);
  expect(await findMismatches(app.db)).toEqual([]);
  expect(await app.db.q('select status from group_members where group_id = $1 and person_id = $2', [goa, asha.id])).toEqual([{ status: 'active' }]);
});

it('two people using one code at once: only one gets in', async () => {
  const g = await guest(tej);
  await bill(tej.id, null, 2000, tej.id, [tej.id, g.id]);
  const i = await tej.post('/invites', { personId: g.id });
  const r = await Promise.all([asha, meera].map(u => u.call('POST', `/invites/${i.code}/connect`, { accept: true })));
  expect(r.map(x => x.status).sort()).toEqual([200, 410]);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('stays exact when new bills arrive while a guest is connecting', async () => {
  const g = await guest(tej);
  const goa = await group(tej.id, [g.id, meera.id]);
  const i = await tej.post('/invites', { personId: g.id });
  await Promise.all([
    asha.post(`/invites/${i.code}/connect`, { accept: true }),
    ...Array.from({ length: 10 }, (_, k) => bill(tej.id, k % 2 ? goa : null, 1000 + k, tej.id, [tej.id, meera.id, g.id])),
  ]);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('a group invite makes the friend an active member', async () => {
  const goa = await group(tej.id, [meera.id]);
  expect(await meera.fails('POST', '/invites', { groupId: goa })).toMatchObject({ status: 403 });
  expect(await asha.fails('POST', '/invites', { groupId: goa })).toMatchObject({ status: 404 });
  const i = await tej.post('/invites', { groupId: goa });
  expect(await tej.fails('POST', `/invites/${i.code}/connect`, { accept: true })).toMatchObject({ status: 422 });
  await asha.post(`/invites/${i.code}/connect`, { accept: true });
  expect((await app.db.one('select status from group_members where group_id = $1 and person_id = $2', [goa, asha.id]))!.status).toBe('active');
});

it('a group made while a guest is connecting never keeps the old guest record', async () => {
  const guests = await Promise.all(Array.from({ length: 6 }, (_, k) => guest(tej, 'Ravi ' + k)));
  const base = await group(tej.id, [meera.id]);
  await Promise.all(guests.map(async (g, k) => {
    const friend = await app.user(`Friend ${n} ${k}`);
    const i = await tej.post('/invites', { personId: g.id });
    // Any of the three may win. A refusal is fine; a group that points to a replaced person is not.
    await Promise.all([
      friend.call('POST', `/invites/${i.code}/connect`, { accept: true }),
      tej.call('POST', '/groups', { id: uuid(), name: 'Trip', type: 'travel', memberIds: [g.id] }),
      tej.call('POST', `/groups/${base}/members`, { add: [g.id] }),
    ]);
  }));
  expect(await app.db.q('select 1 from group_members m join people p on p.id = m.person_id where p.merged_into is not null')).toEqual([]);
  expect(await findMismatches(app.db)).toEqual([]);
});

it('a friend who joins without the link is asked about bills already added for them', async () => {
  const email = `ravi${n}@example.com`;
  const g = await guest(tej, 'Ravi', { emailHash: emailHash(email) });
  const other = await guest(meera, 'Ravi K', { emailHash: emailHash(email) });
  await bill(tej.id, null, 5000, tej.id, [tej.id, g.id]);
  const ravi = await app.user('Ravi', { email });
  const asks = async () => ((await ravi.get('/snapshot')).actions as ActivityItem[]).filter(a => a.kind === 'connect-asks');
  expect((await asks()).map(a => a.by).sort()).toEqual([tej.id, meera.id].sort());
  expect(((await ravi.get('/snapshot')).people as Person[]).map(p => p.id)).toEqual(expect.arrayContaining([tej.id, meera.id]));
  // Nothing has moved yet, and nobody else can answer.
  expect((await ravi.get('/snapshot')).balances).toEqual([]);
  const mine = (await asks()).find(a => a.by === tej.id)!;
  expect(await asha.fails('POST', `/invites/${mine.data.code}/connect`, { accept: true })).toMatchObject({ status: 403 });
  await ravi.post(`/invites/${mine.data.code}/connect`, { accept: true });
  expect((await ravi.get('/snapshot')).balances).toEqual([{ scope: 'direct', from: ravi.id, to: tej.id, amount: 2500 }]);
  // The normal link for the same guest closes the question too, and "not me" is an answer.
  const i = await meera.post('/invites', { personId: other.id });
  await ravi.post(`/invites/${i.code}/connect`, { accept: false });
  expect(await asks()).toEqual([]);
  expect(await findMismatches(app.db)).toEqual([]);
});
