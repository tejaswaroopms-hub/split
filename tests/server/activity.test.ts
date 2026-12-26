import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { ActivityItem, ActivityKind } from '../../shared/api';
import { change } from '../../server/change';
import { scrub } from '../../server/routes/events';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let tej: User, asha: User;
beforeAll(async () => {
  app = await startApp();
  [tej, asha] = [await app.user('Tej'), await app.user('Asha')];
});
const note = (kind: ActivityKind, needsAction = false) => change(asha.id, uuid(), async tx => { tx.note({ to: tej.id, kind, needsAction, data: { title: 'Tea' } }); });

it('pages through items saved at the same moment without losing or repeating one', async () => {
  await change(asha.id, uuid(), async tx => { for (let i = 0; i < 65; i++) tx.note({ to: tej.id, kind: 'comment', data: { title: String(i) } }); });
  const seen: string[] = [];
  let next: string | undefined;
  do {
    const page = (await tej.get('/activity' + (next ? '?before=' + next : ''))) as { items: ActivityItem[]; next?: string };
    seen.push(...page.items.map(i => i.id));
    next = page.next;
  } while (next);
  expect(seen).toHaveLength(65);
  expect(new Set(seen).size).toBe(65);
  expect((await asha.get('/activity')).items).toEqual([]);
  expect(await tej.fails('GET', '/activity?before=x')).toMatchObject({ status: 422 });
});

it('filters, and reading an item never answers it', async () => {
  await note('payment-asks', true);
  await note('bill-edited');
  const kinds = async (f: string) => ((await tej.get('/activity?filter=' + f)).items as ActivityItem[]).map(i => i.kind);
  expect(await kinds('payments')).toEqual(['payment-asks']);
  expect(await kinds('edits')).toEqual(['bill-edited']);
  await tej.post('/activity/read');
  const [item] = (await tej.get('/activity?filter=action')).items as ActivityItem[];
  expect(item).toMatchObject({ kind: 'payment-asks', needsAction: true, read: true, by: asha.id });
  expect(await tej.fails('GET', '/activity?filter=toString')).toMatchObject({ status: 422 });
});

it('cannot mark someone else’s items as read', async () => {
  await note('comment');
  const [item] = (await tej.get('/activity')).items as ActivityItem[];
  await asha.post('/activity/read', { ids: [item.id] });
  expect((await tej.get('/activity')).items[0].read).toBe(false);
});

it('mutes only what you can see', async () => {
  expect(await tej.fails('POST', '/mutes', { kind: 'group', id: uuid(), on: true })).toMatchObject({ status: 404 });
  await tej.post(`/people/${asha.id}/add`);
  await tej.post('/mutes', { kind: 'person', id: asha.id, on: true });
  expect(await tej.get('/mutes')).toEqual({ mutes: [{ kind: 'person', id: asha.id }] });
  await tej.post('/mutes', { kind: 'person', id: asha.id, on: false });
  expect(await tej.get('/mutes')).toEqual({ mutes: [] });
});

it('keeps the 10 newest alert tokens, and only their owner removes them', async () => {
  for (let i = 0; i < 12; i++) await tej.post('/push', { token: 'token-number-' + i });
  const tokens = async () => (await app.db.q('select token from push_tokens t join users u on u.id = t.user_id where u.person_id = $1', [tej.id])).map(t => t.token);
  expect(await tokens()).toHaveLength(10);
  expect(await tokens()).not.toContain('token-number-1');
  await asha.del('/push', { token: 'token-number-5' });
  expect(await tokens()).toContain('token-number-5');
  await tej.del('/push', { token: 'token-number-5' });
  expect(await tokens()).not.toContain('token-number-5');
});

it('takes personal details out of events', async () => {
  for (const s of ['mail ravi.k@gmail.com', 'pay to ravi@ybl now', 'ref 412345678901', 'paid ₹2,350.50 to him', 'Rs. 500 gone', '/api/x?token=abc', 'Unexpected "Ravi Kumar"', '98765 43210'])
    expect(scrub(s)).not.toMatch(/ravi|gmail|ybl|4123|2,350|500|abc|98765/i);
  expect(scrub('TypeError in bill.tsx:42')).toBe('TypeError in bill.tsx:42');
  await app.client().post('/events', { name: 'crash', data: { message: 'x', email: 'a@b.c', code: 5000, ms: 12.4, screen: 'y'.repeat(999) } });
  const { data } = (await app.db.one("select data from app_events where name = 'crash'"))!;
  expect(data).toEqual({ screen: 'y'.repeat(160), message: 'x', ms: 12 });
  expect(await app.client().fails('POST', '/events', { name: 'anything' })).toMatchObject({ status: 422 });
});

it('limits events', async () => {
  const all = await Promise.all(Array.from({ length: 50 }, () => asha.call('POST', '/events', { name: 'opened' })));
  expect(all.filter(r => r.status === 429).length).toBeGreaterThan(0);
});
