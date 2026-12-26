import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { BillInput, Snapshot } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { startApp, type App } from './helpers';

let app: App;
beforeAll(async () => { app = await startApp(); });

it('sends only what changed, asks for a fresh start when it cannot, and counts this month once', async () => {
  const [a, b] = [await app.user('Anu'), await app.user('Bala')];
  await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [a.id, b.id]);
  const month = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);
  const who = [a.id, b.id];
  const bill = (n: number, over: Partial<BillInput> = {}): BillInput => ({
    title: 'Bill ' + n, total: 1000, date: month + '-01', category: 'food', groupId: null, payers: [{ id: a.id, amount: 1000 }], participants: who, method: 'equal', input: {}, shares: splitEqually(1000, who), ...over,
  });
  const start: Snapshot = await b.get('/snapshot');
  expect(await b.get('/changes?since=' + start.rev)).toEqual({ rev: start.rev, items: [] });

  const id = uuid();
  await a.post('/bills', { id, bill: bill(0) });
  const news = await b.get('/changes?since=' + start.rev);
  expect(news.rev).toBe(start.rev + 1);
  expect(news.items).toContainEqual({ kind: 'bill', id });
  expect(await b.get('/changes?since=999999')).toMatchObject({ reset: true });
  expect((await b.fails('GET', '/changes?since=x')).status).toBe(422);

  // A payer who does not share still sees the total, with no share of their own. An old bill is not this month.
  await a.post('/bills', { id: uuid(), bill: bill(1, { participants: [b.id], shares: { [b.id]: 1000 }, category: 'cab' }) });
  await a.post('/bills', { id: uuid(), bill: bill(2, { date: '2020-01-01' }) });
  expect((await a.get('/snapshot')).month).toEqual({ month, share: 500, total: 2000, bills: 2, byCategory: [{ category: 'food', share: 500, total: 1000 }, { category: 'cab', share: 0, total: 1000 }] });

  for (let i = 0; i < 32; i++) await a.post('/bills', { id: uuid(), bill: bill(i) });
  const one = await b.get('/bills?scope=direct&person=' + a.id);
  const two = await b.get('/bills?scope=direct&person=' + a.id + '&before=' + one.next);
  expect([one.items.length, two.items.length, two.next]).toEqual([30, 5, undefined]);
  expect(new Set([...one.items, ...two.items].map((x: { id: string }) => x.id)).size).toBe(35);
  expect((await b.get('/bills?month=2020-01')).items).toHaveLength(1);
  expect((await b.get('/bills?category=cab')).items).toHaveLength(1);
  expect((await b.fails('GET', '/bills?before=zzz')).status).toBe(422);

  await app.db.q('delete from feed_items where person_id = $1 and rev <= $2', [b.id, start.rev + 5]);
  expect(await b.get('/changes?since=' + start.rev)).toMatchObject({ reset: true, items: [] });
}, 60000);
