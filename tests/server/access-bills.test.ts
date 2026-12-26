import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { splitEqually } from '../../shared/money/split';
import { startApp, type App } from './helpers';

let app: App;
beforeAll(async () => { app = await startApp(); });

it('shows bills and groups only to the right people, and lets nobody leave a debt behind', async () => {
  const [owner, member, invited, stranger] = [await app.user('Olga'), await app.user('Mani'), await app.user('Indu'), await app.user('Sam')];
  for (const u of [member, invited]) await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [owner.id, u.id]);
  const group = uuid();
  await owner.post('/groups', { id: group, name: 'Flat', type: 'home', memberIds: [member.id, invited.id] });
  await member.post(`/groups/${group}/join`);

  const make = async (who: string[]) => {
    const id = uuid();
    await owner.post('/bills', { id, bill: { title: 'Rent', total: 1000, date: '2026-12-01', category: 'home', groupId: group, payers: [{ id: owner.id, amount: 1000 }], participants: who, method: 'equal', input: {}, shares: splitEqually(1000, who) } });
    return id;
  };
  const withMember = await make([owner.id, member.id]);
  const without = await make([owner.id, invited.id]);

  for (const u of [owner, member, invited]) expect((await u.get('/bills/' + withMember)).bill.id).toBe(withMember);
  expect((await owner.get('/bills/' + without)).can).toMatchObject({ edit: true, delete: true });
  expect((await member.get('/bills/' + without)).can).toEqual({ edit: false, delete: false, reply: false, seeReceipt: false });

  const nobody = app.client();
  const tries: [string, string, Record<string, unknown>?][] = [
    ['GET', '/bills/' + withMember], ['GET', '/bills?scope=' + group], ['DELETE', '/bills/' + withMember], ['POST', `/bills/${withMember}/restore`],
    ['POST', `/bills/${withMember}/comments`, { text: 'Hi' }], ['POST', `/bills/${withMember}/reply`, { reply: 'accept', version: 1 }],
    ['POST', `/bills/${withMember}/resolve`, { disputeId: uuid() }], ['PATCH', '/groups/' + group, { version: 1, name: 'Mine' }],
    ...['join', 'leave', 'archive', 'unarchive', 'delete', 'restore'].map((x): [string, string] => ['POST', `/groups/${group}/${x}`]),
    ['POST', `/groups/${group}/owner`, { personId: stranger.id }], ['POST', `/groups/${group}/members`, { add: [stranger.id] }],
  ];
  for (const [m, p, b] of tries) {
    expect((await stranger.fails(m, p, b)).status, `${m} ${p}`).toBe(404);
    expect((await nobody.fails(m, p, b)).status, `${m} ${p}`).toBe(401);
  }
  expect(await stranger.get('/snapshot')).toMatchObject({ groups: [], recentBills: [], balances: [] });
  for (const x of ['archive', 'delete']) expect((await member.fails('POST', `/groups/${group}/${x}`)).status).toBe(403);

  // Leaving waits until every balance is zero.
  expect((await member.fails('POST', `/groups/${group}/leave`)).message).toContain('balance');
  expect((await owner.fails('POST', `/groups/${group}/members`, { remove: member.id })).message).toContain('balance');
  expect((await owner.fails('POST', `/groups/${group}/delete`)).status).toBe(422);
  expect((await owner.fails('POST', `/groups/${group}/leave`)).message).toContain('owner');
  await owner.del('/bills/' + withMember);
  await member.post(`/groups/${group}/leave`);

  // Someone who left keeps the bills they were on, and nothing else.
  expect((await member.get('/bills/' + withMember)).bill.status).toBe('deleted');
  expect((await member.fails('GET', '/bills/' + without)).status).toBe(404);
  expect((await member.get('/snapshot')).groups).toEqual([]);

  const back = await owner.post(`/groups/${group}/members`, { add: [member.id] });
  expect(back.group.members.find((m: { id: string }) => m.id === member.id).status).toBe('invited');
  await owner.del('/bills/' + without);
  await owner.post(`/groups/${group}/delete`);
  expect((await owner.post(`/groups/${group}/restore`)).group.deleted).toBe(false);
}, 60000);
