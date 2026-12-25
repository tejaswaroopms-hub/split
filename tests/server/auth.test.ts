import { generateKeyPair, SignJWT } from 'jose';
import { beforeAll, expect, it } from 'vitest';
import type { Access, ActivityItem, Session } from '../../shared/api';
import { keys } from '../../server/google';
import { emailHash } from '../../server/ids';
import { startApp, type App } from './helpers';

let app: App;
let owner: Awaited<ReturnType<App['user']>>;
beforeAll(async () => {
  app = await startApp();
  owner = await app.user('Owner');
});
const signIn = (body: unknown, headers?: Record<string, string>) => app.raw('POST', '/session', { body, headers });
const test = (email: string, o: object = {}) => signIn({ test: { email, name: 'Someone' }, device: 'Phone', ...o });
const code = async (r: Response) => `${r.status} ${(await r.json()).error?.code}`;

it('signs in, returns a full Me and sets a safe cookie', async () => {
  const tej = await app.user('Tej');
  expect(tej.me).toMatchObject({ name: 'Tej', email: 'tej@example.com', setupDone: false, findable: true, linksShowUpi: true, owner: false, settings: { theme: 'auto', quiet: null, push: { bills: true } } });
  expect(owner.me.owner).toBe(true);
  const r = await test('tej@example.com');
  expect(r.headers.get('set-cookie')).toMatch(/^split=[\w-]{32}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000$/);
  const secure = await signIn({ test: { email: 'tej@example.com', name: 'T' } }, { 'x-forwarded-proto': 'https' });
  expect(secure.headers.get('set-cookie')).toMatch(/^__Host-split=.*; Secure$/);
  // The code itself is never saved.
  const saved = r.headers.get('set-cookie')!.match(/=([\w-]+)/)![1];
  expect(await app.db.one('select 1 from sessions where token_hash = $1', [saved])).toBeNull();
});

it('config is public and holds no secrets', async () => {
  expect(await app.client().get('/config')).toEqual({ firebase: null, privacyContact: 'privacy@example.com', testSignIn: true });
});

it('strangers, made-up codes and other sites are refused', async () => {
  expect(await app.client().fails('GET', '/sessions')).toMatchObject({ status: 401, code: 'signed-out' });
  expect(await app.client('split=' + 'x'.repeat(32)).fails('GET', '/sessions')).toMatchObject({ status: 401 });
  expect(await code(await signIn({ test: { email: 'tej@example.com', name: 'T' } }, { origin: 'http://evil.test' }))).toBe('403 not-allowed');
  expect(await code(await app.raw('POST', '/sessions/end', { cookie: owner.cookie, body: {}, headers: { origin: '' } }))).toBe('403 not-allowed');
  process.env.SPLIT_TEST_AUTH = '0';
  expect(await code(await test('tej@example.com'))).toBe('422 invalid');
  process.env.SPLIT_TEST_AUTH = '1';
});

it('two first sign-ins at the same moment make one account', async () => {
  await owner.post('/access', { email: 'Both@example.com', status: 'allowed' });
  const all = await Promise.all(Array.from({ length: 5 }, () => test('both@example.com')));
  expect(all.map(r => r.status)).toEqual([200, 200, 200, 200, 200]);
  expect(new Set(await Promise.all(all.map(async r => (await r.json()).me.personId))).size).toBe(1);
});

it('expired and ended sessions stop working', async () => {
  const a = await app.user('Asha');
  await app.db.q("update sessions set expires_at = now() - interval '1 second' where user_id = (select id from users where person_id = $1)", [a.id]);
  expect(await a.fails('GET', '/sessions')).toMatchObject({ status: 401 });
  const b = await app.user('Asha');
  await b.del('/session');
  expect(await b.fails('GET', '/sessions')).toMatchObject({ status: 401 });
});

it('lists devices, signs out others, and cannot touch someone else’s', async () => {
  const [one, two, three] = [await app.user('Meera'), await app.user('Meera'), await app.user('Meera')];
  const { sessions } = (await one.get('/sessions')) as { sessions: Session[] };
  expect(sessions).toHaveLength(3);
  expect(await owner.fails('POST', '/sessions/end', { id: sessions.find(s => s.current)!.id })).toMatchObject({ status: 404 });
  const other = ((await two.get('/sessions')) as { sessions: Session[] }).sessions.find(s => s.current)!;
  await one.post('/sessions/end', { id: other.id });
  expect(await two.fails('GET', '/sessions')).toMatchObject({ status: 401 });
  await one.post('/sessions/end');
  expect(await three.fails('GET', '/sessions')).toMatchObject({ status: 401 });
  expect((await one.get('/sessions')).sessions).toHaveLength(1);
  const { items } = (await one.get('/activity')) as { items: ActivityItem[] };
  expect(items.map(i => [i.kind, i.data.device])).toEqual([['new-sign-in', 'Test phone'], ['new-sign-in', 'Test phone']]);
});

it('polling does not write, but an old "last seen" is refreshed', async () => {
  const a = await app.user('Ravi');
  const seen = async () => +(await app.db.one('select seen_at from sessions s join users u on u.id = s.user_id where u.person_id = $1', [a.id]))!.seen_at;
  const first = await seen();
  await a.get('/sessions');
  expect(await seen()).toBe(first);
  await app.db.q("update sessions set seen_at = now() - interval '11 minutes' where user_id = (select id from users where person_id = $1)", [a.id]);
  await a.get('/sessions');
  expect(await seen()).toBeGreaterThanOrEqual(first);
});

it('someone not on the list waits, the owner is told once, and approving lets them in', async () => {
  const tej = await app.user('Tej');
  const invite = await tej.post('/invites');
  expect(await code(await test('new@example.com', { inviteCode: invite.code }))).toBe('403 waiting');
  expect(await code(await test('new@example.com'))).toBe('403 waiting');
  const asks = async () => ((await owner.get('/activity?filter=action')).items as ActivityItem[]).filter(i => i.data.email === 'new@example.com');
  expect(await asks()).toHaveLength(1);
  const { people, limit } = (await owner.get('/access')) as { people: Access[]; limit: number };
  expect(limit).toBe(100);
  expect(people.find(p => p.email === 'new@example.com')).toMatchObject({ status: 'waiting', name: 'Someone', invitedBy: tej.id });

  // Refused people get exactly the same answer.
  const waiting = await (await test('new@example.com')).json();
  await owner.post('/access', { email: 'new@example.com', status: 'refused' });
  expect(await (await test('new@example.com')).json()).toEqual(waiting);
  expect(await asks()).toHaveLength(0);

  await owner.post('/access', { email: 'new@example.com', status: 'allowed' });
  const r = await test('new@example.com');
  expect(r.status).toBe(200);
  const them = app.client(r.headers.get('set-cookie')!.split(';')[0]);
  await them.get('/sessions');
  await owner.post('/access', { email: 'new@example.com', status: 'refused' });
  expect(await them.fails('GET', '/sessions')).toMatchObject({ status: 401 });
});

it('only the owner manages the list, and cannot remove themself', async () => {
  const tej = await app.user('Tej');
  expect(await tej.fails('GET', '/access')).toMatchObject({ status: 403 });
  expect(await tej.fails('POST', '/access', { email: 'x@example.com', status: 'allowed' })).toMatchObject({ status: 403 });
  expect(await owner.fails('POST', '/access', { email: 'OWNER@example.com', status: 'refused' })).toMatchObject({ status: 403 });
});

it('sign-ups are closed without a privacy contact, except for the owner', async () => {
  process.env.PRIVACY_CONTACT = '';
  expect(await code(await test('tej@example.com'))).toBe('403 closed');
  expect((await test('owner@example.com')).status).toBe(200);
  process.env.PRIVACY_CONTACT = 'privacy@example.com';
});

it('never lets in more than 100 people, even when several are approved at once', async () => {
  const { n } = (await app.db.one("select count(*) n from allowed_emails where status = 'allowed'"))!;
  for (let i = n; i < 99; i++) await app.db.q("insert into allowed_emails (email_hash, email, status) values ($1, $2, 'allowed')", [emailHash(`p${i}@example.com`), `p${i}@example.com`]);
  const r = await Promise.all([1, 2, 3].map(i => owner.call('POST', '/access', { email: `last${i}@example.com`, status: 'allowed' })));
  expect(r.map(x => x.status).sort()).toEqual([200, 422, 422]);
  expect((await app.db.one("select count(*) n from allowed_emails where status = 'allowed'"))!.n).toBe(100);
  // Someone already in can be saved again.
  await owner.post('/access', { email: 'p98@example.com', status: 'allowed' });
});

it('checks every part of a Google token, and the App Check token when it is set up', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  keys.signIn = keys.appCheck = async () => publicKey;
  process.env.FIREBASE_WEB_CONFIG = JSON.stringify({ projectId: 'split-test', messagingSenderId: '123', appId: 'app-1' });
  const now = Math.floor(Date.now() / 1000);
  const good = { email: 'owner@example.com', email_verified: true, name: 'Owner', auth_time: now - 10, firebase: { sign_in_provider: 'google.com' } };
  const make = (claims: object = {}, o: { iss?: string; aud?: string; exp?: number; key?: CryptoKey } = {}) =>
    new SignJWT({ ...good, ...claims }).setProtectedHeader({ alg: 'RS256' }).setSubject('google-1').setIssuer(o.iss ?? 'https://securetoken.google.com/split-test')
      .setAudience(o.aud ?? 'split-test').setIssuedAt(now - 10).setExpirationTime(o.exp ?? now + 3000).sign(o.key ?? privateKey);
  const send = async (idToken: string, headers?: Record<string, string>) => (await signIn({ idToken, device: 'P' }, headers)).status;
  expect(await send(await make())).toBe(200);
  // Email and password works too, but only for a confirmed email: see the refused ones below.
  expect(await send(await make({ firebase: { sign_in_provider: 'password' }, name: undefined }))).toBe(200);
  const bad = [
    make({ email_verified: false }), make({ auth_time: now - 400 }), make({ auth_time: undefined }), make({ firebase: { sign_in_provider: 'phone' } }), make({ firebase: { sign_in_provider: 'password' }, email_verified: false }),
    make({}, { iss: 'https://securetoken.google.com/other' }), make({}, { aud: 'other' }), make({}, { exp: now - 100 }), make({}, { key: other.privateKey }),
  ];
  for (const t of bad) expect(await send(await t)).toBe(401);
  expect(await send('nonsense')).toBe(401);

  process.env.APP_CHECK_SITE_KEY = 'site';
  const check = (sub: string, aud = 'projects/123') =>
    new SignJWT({}).setProtectedHeader({ alg: 'RS256' }).setSubject(sub).setIssuer('https://firebaseappcheck.googleapis.com/123').setAudience([aud]).setExpirationTime('1h').sign(privateKey);
  expect(await send(await make())).toBe(403);
  expect(await send(await make(), { 'x-app-check': await check('app-2') })).toBe(403);
  expect(await send(await make(), { 'x-app-check': await check('app-1', 'projects/9') })).toBe(403);
  expect(await send(await make(), { 'x-app-check': await check('app-1') })).toBe(200);
  delete process.env.APP_CHECK_SITE_KEY;
  delete process.env.FIREBASE_WEB_CONFIG;
});
