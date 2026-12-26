import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { findMismatches, savedPairs } from '../../server/balances';
import { change } from '../../server/change';
import { emailHash } from '../../server/ids';
import { startApp, type App } from './helpers';

let app: App;
beforeAll(async () => { app = await startApp(); });
const bill = (by: string, group: string | null, title: string, who: string[], each = 5050) => change(by, uuid(), async tx => {
  await tx.lock({ groups: [group], people: group ? [] : who });
  const id = uuid();
  await tx.q("insert into bills (id, group_id, title, total, date, category, method, created_by) values ($1,$2,$3,$4,'2026-12-01','food','equal',$5)", [id, group, title, each * who.length, by]);
  await tx.q('insert into bill_payers values ($1,$2,$3,0)', [id, by, each * who.length]);
  for (const [i, p] of who.entries()) await tx.q('insert into bill_shares (bill_id, person_id, amount, position) values ($1,$2,$3,$4)', [id, p, each, i]);
  return { id };
});
const PNG = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000', 'hex').toString('base64');

it('saves name, photo, UPI ID and settings, and keeps what was not sent', async () => {
  const tej = await app.user('Tej');
  const { me } = await tej.patch('/me', { name: ' Tejas ', photo: PNG, upi: 'tej.1@okaxis', setupDone: true, settings: { quiet: { from: 1320, to: 420 }, push: { bills: false } } });
  expect(me).toMatchObject({ name: 'Tejas', photo: expect.stringMatching(`^/api/people/${tej.id}/photo\\?v=\\w{10}$`), upi: 'tej.1@okaxis', setupDone: true, settings: { theme: 'auto', quiet: { from: 1320, to: 420 }, push: { bills: false, edits: true } } });
  const see = async (cookie?: string) => app.raw('GET', me.photo.slice(4), { cookie });
  expect(Buffer.from(await (await see(tej.cookie)).arrayBuffer()).toString('base64')).toBe(PNG.split(',')[1]);
  expect((await see((await app.user('Friend')).cookie)).status).toBe(200); // findable by email, so the photo is no secret
  expect((await see()).status).toBe(401);
  await tej.patch('/me', { findable: false });
  expect((await see((await app.user('Stranger')).cookie)).status).toBe(404);
  const next = (await tej.patch('/me', { photo: null, upi: '', settings: { theme: 'dark' } })).me;
  expect(next.photo).toBeUndefined();
  expect(next.upi).toBeUndefined();
  expect(next.settings).toMatchObject({ theme: 'dark', quiet: { from: 1320, to: 420 }, push: { bills: false } });
  // The saved answer must not keep an email.
  expect(await app.db.one("select 1 from changes where response::text like '%@example.com%'")).toBeNull();
});

it('refuses bad photos, UPI IDs and settings', async () => {
  const tej = await app.user('Tej');
  const b64 = (s: string) => Buffer.from(s).toString('base64');
  const bad = [
    { photo: 'data:image/svg+xml;base64,' + b64('<svg onload=alert(1)>') }, { photo: 'data:image/png;base64,' + b64('<svg/>') }, { photo: 'https://evil.test/a.png' },
    { photo: PNG + 'A'.repeat(40000) }, { upi: 'no-at-sign' }, { upi: 'a b@ybl' }, { upi: 'x@y.com' }, { name: '' }, { name: 'x'.repeat(61) }, { color: 9 },
    { settings: { theme: 'pink' } }, { settings: { quiet: { from: 0, to: 1440 } } }, { settings: { extra: 1 } },
  ];
  for (const b of bad) expect(await tej.fails('PATCH', '/me', b)).toMatchObject({ status: 422 });
});

it('findable keeps the directory in step', async () => {
  const a = await app.user('Findable');
  const listed = async () => !!(await app.db.one('select 1 from directory where person_id = $1', [a.id]));
  expect(await listed()).toBe(true);
  await a.patch('/me', { findable: false });
  expect(await listed()).toBe(false);
  await app.user('Findable');
  expect(await listed()).toBe(false);
  await a.patch('/me', { findable: true });
  expect(await listed()).toBe(true);
});

it('exports own bills only, with exact amounts and no formulas', async () => {
  const [a, b, c] = [await app.user('Csv A'), await app.user('Csv B'), await app.user('Csv C')];
  await a.patch('/me', { name: '=cmd|calc' });
  await bill(a.id, null, '=HYPERLINK("http://evil.test","x")', [a.id, b.id]);
  await bill(a.id, null, 'Secret', [a.id, c.id]);
  const r = await app.raw('GET', '/export.csv', { cookie: b.cookie });
  expect(r.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  const bytes = Buffer.from(await r.arrayBuffer());
  expect(bytes.subarray(0, 3).toString('hex')).toBe('efbbbf');
  const text = bytes.toString();
  expect(text).toContain(`"'=HYPERLINK(""http://evil.test"",""x"")"`);
  expect(text).toContain(`"'=cmd|calc"`);
  expect(text).toContain('"101.00"');
  expect(text).toContain('"50.50"');
  expect(text).not.toContain('Secret');
  expect(await app.client().fails('GET', '/export.csv')).toMatchObject({ status: 401 });
});

it('the only owner cannot delete their account', async () => {
  const owner = await app.user('Owner');
  expect(await owner.fails('DELETE', '/me', { confirm: 'DELETE' })).toMatchObject({ status: 403 });
});

it('deleting an account removes personal details, and every balance stays exact', async () => {
  const [a, b, c] = [await app.user('Gone'), await app.user('Stays'), await app.user('Later')];
  await a.patch('/me', { upi: 'gone@ybl', photo: PNG });
  const [goa, home, alone] = [uuid(), uuid(), uuid()];
  for (const [g, who] of [[goa, [a, b, c]], [home, [b, a]], [alone, [a]]] as const) {
    await app.db.q("insert into groups (id, name, type, owner_id, created_by) values ($1, 'Goa', 'travel', $2, $2)", [g, who[0].id]);
    for (const [i, m] of who.entries()) await app.db.q("insert into group_members (group_id, person_id, status, joined_at) values ($1, $2, 'active', now() + $3 * interval '1 minute')", [g, m.id, i]);
  }
  await bill(a.id, goa, 'Cab', [a.id, b.id]);
  await bill(b.id, null, 'Tea', [a.id, b.id], 1000);
  await b.post('/people', { name: 'Gone friend', emailHash: emailHash(a.email) });
  const invite = await a.post('/invites');
  const before = [await savedPairs(app.db, goa), await savedPairs(app.db, 'direct')];

  expect(await a.fails('DELETE', '/me', { confirm: 'delete' })).toMatchObject({ status: 422 });
  await a.del('/me', { confirm: 'DELETE' });

  expect(await a.fails('GET', '/sessions')).toMatchObject({ status: 401 });
  expect(await app.db.one('select name, kind, photo from people where id = $1', [a.id])).toEqual({ name: 'Deleted user', kind: 'deleted', photo: null });
  expect([await savedPairs(app.db, goa), await savedPairs(app.db, 'direct')]).toEqual(before);
  expect(await findMismatches(app.db)).toEqual([]);
  // Nothing that names them is left.
  for (const t of ['users', 'allowed_emails', 'activity', 'changes', 'people', 'directory'])
    expect(await app.db.one(`select 1 from ${t} x where x::text like '%' || $1 || '%' or x::text like '%' || $2 || '%' or x::text like '%gone@ybl%'`, [a.email, emailHash(a.email)]), t).toBeNull();
  const place = (g: string) => app.db.one('select g.owner_id, m.status from groups g join group_members m on m.group_id = g.id and m.person_id = $2 where g.id = $1', [g, a.id]);
  // The oldest member takes over. Money is still open in Goa, so the record stays a member there.
  expect(await place(goa)).toEqual({ owner_id: b.id, status: 'active' });
  expect(await place(home)).toEqual({ owner_id: b.id, status: 'left' });
  expect(await place(alone)).toEqual({ owner_id: a.id, status: 'active' });
  expect(await app.client().fails('GET', '/invites/' + invite.code)).toMatchObject({ status: 410 });
  // They have to ask again.
  expect((await app.raw('POST', '/session', { body: { test: { email: a.email, name: 'Gone' } } })).status).toBe(403);
});
