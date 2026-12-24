import { exportPKCS8, generateKeyPair } from 'jose';
import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import type { ActivityKind } from '../../shared/api';
import { indiaMinute, isQuiet, net, words } from '../../server/alerts';
import { change, inFlight, type Note } from '../../server/change';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let tej: User, asha: User;
let account = '';
let sent: { token: string; data: { title: string; body: string; link: string; tag: string } }[] = [];
let passes = 0;
const dead = new Set<string>();
beforeAll(async () => {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  account = JSON.stringify({ client_email: 'a@split.test', project_id: 'split-test', private_key: await exportPKCS8(privateKey) });
  app = await startApp({ FIREBASE_SERVICE_ACCOUNT: account });
  net.fetch = async (url, init) => {
    if (url.includes('oauth2')) { passes++; return Response.json({ access_token: 'pass', expires_in: 3600 }); }
    const { message } = JSON.parse(init.body as string);
    if (dead.has(message.token)) return Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 });
    sent.push(message);
    return Response.json({});
  };
  [tej, asha] = [await app.user('Tej'), await app.user('Asha')];
  await tej.post('/push', { token: 'tej-phone-1' });
  await asha.post('/push', { token: 'asha-phone-1' });
});
beforeEach(async () => {
  await Promise.all(inFlight);
  sent = [];
  await tej.patch('/me', { settings: { quiet: null, push: { bills: true, edits: true, payments: true, disputes: true, groups: true } } });
});
async function act(kind: ActivityKind, data: Note['data'] = {}, groupId?: string) {
  await change(asha.id, uuid(), async tx => { for (const to of [tej.id, asha.id]) tx.note({ to, kind, data, groupId }); });
  await Promise.all(inFlight);
}

it('knows quiet hours, also over midnight', () => {
  const night = { from: 22 * 60, to: 7 * 60 };
  expect([21 * 60 + 59, 22 * 60, 0, 6 * 60 + 59, 7 * 60].map(m => isQuiet(night, m))).toEqual([false, true, true, true, false]);
  expect([539, 540, 599, 600].map(m => isQuiet({ from: 540, to: 600 }, m))).toEqual([false, true, true, false]);
  expect(isQuiet(null, 0)).toBe(false);
  expect(indiaMinute(Date.UTC(2026, 11, 24, 18, 45))).toBe(15);
});

it('tells the others in plain words, never the person who acted', async () => {
  await act('bill-added', { title: 'Dinner', total: 235000, share: 58750 });
  expect(sent).toEqual([{ token: 'tej-phone-1', data: { title: 'Asha added Dinner', body: 'Total ₹2,350. Your share is ₹587.50', link: '/activity', tag: expect.any(String) }, webpush: expect.anything() }]);
  await act('comment');
  expect(passes).toBe(1);
});

it('has words for every kind, and never calls a payment successful', () => {
  const kinds: ActivityKind[] = [
    'bill-added', 'bill-edited', 'bill-deleted', 'bill-restored', 'bill-accepted', 'dispute', 'question', 'comment', 'dispute-resolved', 'payment-asks', 'payment-confirmed', 'payment-rejected',
    'payment-changed', 'payment-cancelled', 'group-invite', 'group-joined', 'group-left', 'group-changed', 'plan-applied', 'plan-undone', 'friend-joined', 'connect-asks', 'access-asks', 'new-sign-in', 'report', 'system',
  ];
  const facts: Note['data'][] = [{}, { title: 'Tea', amount: 100, total: 100, share: 50, reason: 'why' }];
  for (const kind of kinds) for (const data of facts) {
    const w = words({ kind, data }, 'Asha');
    expect(w.title && w.body, kind).toBeTruthy();
    expect(w.title + w.body).not.toMatch(/undefined|null|NaN|success|room/i);
  }
});

it('respects switches, mutes, blocks and quiet hours, but keeps the item in Activity', async () => {
  const goa = uuid();
  await app.db.q("insert into groups (id, name, type, owner_id, created_by) values ($1, 'Goa', 'travel', $2, $2)", [goa, tej.id]);
  await app.db.q("insert into group_members (group_id, person_id, status) values ($1, $2, 'active'), ($1, $3, 'active')", [goa, tej.id, asha.id]);
  await tej.patch('/me', { settings: { push: { bills: false } } });
  await act('bill-added');
  expect(sent).toHaveLength(0);
  await act('bill-edited');
  expect(sent).toHaveLength(1);

  await tej.post('/mutes', { kind: 'group', id: goa, on: true });
  await act('comment', {}, goa);
  expect(sent).toHaveLength(1);
  await tej.post('/mutes', { kind: 'group', id: goa, on: false });
  await act('comment', {}, goa);
  expect(sent).toHaveLength(2);
  expect(sent[1].data.link).toBe('/group/' + goa);
  await tej.post(`/people/${asha.id}/block`, { on: true });
  await act('comment');
  expect(sent).toHaveLength(2);
  await tej.post(`/people/${asha.id}/block`, { on: false });

  const now = indiaMinute();
  await tej.patch('/me', { settings: { quiet: { from: (now + 1430) % 1440, to: (now + 60) % 1440 } } });
  const count = async () => (await app.db.one('select count(*) n from activity where person_id = $1', [tej.id]))!.n;
  const before = await count();
  await act('payment-asks', { amount: 5000 });
  expect(sent).toHaveLength(2);
  expect(await count()).toBe(before + 1);

  // A new sign-in is always worth knowing about.
  await app.user('Tej');
  await Promise.all(inFlight);
  expect(sent[2]).toMatchObject({ token: 'tej-phone-1', data: { title: 'New sign-in to your account' } });
});

it('forgets phones that are gone, and still reaches the others', async () => {
  await tej.post('/push', { token: 'tej-phone-2' });
  dead.add('tej-phone-1');
  await act('comment');
  expect(sent.map(s => s.token)).toEqual(['tej-phone-2']);
  expect((await app.db.q("select token from push_tokens where token like 'tej%'")).map(t => t.token)).toEqual(['tej-phone-2']);
});

it('does nothing without a service account', async () => {
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  await act('comment');
  expect(sent).toHaveLength(0);
  process.env.FIREBASE_SERVICE_ACCOUNT = account;
});
