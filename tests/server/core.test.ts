import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { splitEqually } from '../../shared/money/split';
import { findMismatches, savedPairs } from '../../server/balances';
import { change, type Tx } from '../../server/change';
import { db } from '../../server/db';
import { startApp } from './helpers';

const people = Array.from({ length: 10 }, uuid);
const group = uuid();

beforeAll(async () => {
  await startApp();
  for (const p of people) await db.q("insert into people (id, name, kind) values ($1, 'Test', 'user')", [p]);
  await db.q("insert into groups (id, name, type, owner_id, created_by) values ($1, 'Goa', 'travel', $2, $2)", [group, people[0]]);
});

async function addBill(tx: Tx, groupId: string | null, total: number, payer: string, who: string[], shares = splitEqually(total, who)) {
  await tx.lock({ groups: [groupId], people: groupId ? [] : [...who, payer] });
  const id = uuid();
  await tx.q("insert into bills (id, group_id, title, total, date, category, method, created_by) values ($1,$2,'Dinner',$3,'2026-12-01','food','equal',$4)", [id, groupId, total, tx.by]);
  await tx.q('insert into bill_payers values ($1,$2,$3,0)', [id, payer, total]);
  for (const [i, p] of who.entries()) await tx.q('insert into bill_shares (bill_id, person_id, amount, position) values ($1,$2,$3,$4)', [id, p, shares[p], i]);
  tx.touch(who, 'bill', id);
  tx.note({ to: who[1], kind: 'bill-added', billId: id });
  return { id };
}
const net = async (scope: string) => (await savedPairs(db, scope)).reduce((n, t) => n + t.amount, 0);

it('ten people adding to one group at the same moment all count, exactly', async () => {
  await Promise.all(Array.from({ length: 50 }, (_, i) => change(people[i % 10], uuid(), tx => addBill(tx, group, 10007 + i, people[i % 10], people))));
  expect((await db.one('select count(*) n from bills where group_id = $1', [group]))!.n).toBe(50);
  expect(await findMismatches(db)).toEqual([]);
  // Every person hears about every one of the 50 changes, in order, with none lost.
  for (const p of people) expect((await db.one('select rev from feed where person_id = $1', [p]))!.rev).toBe(50);
});

it('the same change sent five times at once is saved once, and every copy gets the same answer', async () => {
  const id = uuid();
  const before = (await db.one('select count(*) n from bills'))!.n;
  const answers = await Promise.all(Array.from({ length: 5 }, () => change(people[0], id, tx => addBill(tx, null, 5000, people[0], people.slice(0, 3)))));
  expect(new Set(answers.map(a => a.id)).size).toBe(1);
  expect((await db.one('select count(*) n from bills'))!.n).toBe(before + 1);
});

it('someone else cannot reuse a change ID to read its answer', async () => {
  const id = uuid();
  await change(people[0], id, async () => ({ secret: 1 }));
  await expect(change(people[1], id, async () => ({}))).rejects.toMatchObject({ code: 'not-allowed' });
});

it('saves nothing at all when something fails half way, and the change can be tried again', async () => {
  const id = uuid();
  const count = async () => (await db.one('select (select count(*) from bills) + (select count(*) from activity) + (select count(*) from feed_items) n'))!.n;
  const [bills, money] = [await count(), await net(group)];
  await expect(change(people[0], id, async tx => { await addBill(tx, group, 9999, people[0], people); throw new Error('lost connection'); })).rejects.toThrow('lost connection');
  expect([await count(), await net(group)]).toEqual([bills, money]);
  await change(people[0], id, tx => addBill(tx, group, 9999, people[0], people));
  expect(await findMismatches(db)).toEqual([]);
});

it('the database refuses a bill that does not add up', async () => {
  await expect(change(people[0], uuid(), tx => addBill(tx, null, 1000, people[0], people.slice(0, 2), { [people[0]]: 500, [people[1]]: 499 }))).rejects.toThrow('shares do not add up');
});

it('direct bills between overlapping friends stay right when saved together', async () => {
  await Promise.all(Array.from({ length: 40 }, (_, i) => {
    const who = [people[i % 10], people[(i + 3) % 10], people[(i + 7) % 10]];
    return change(who[0], uuid(), tx => addBill(tx, null, 1000 + i, who[0], who));
  }));
  expect(await findMismatches(db)).toEqual([]);
});

it('the nightly check notices a saved balance that is wrong', async () => {
  await db.q('update balances set amount = amount + 1 where ctid = (select ctid from balances where scope = $1 limit 1)', [group]);
  expect(await findMismatches(db)).toEqual([group]);
});
