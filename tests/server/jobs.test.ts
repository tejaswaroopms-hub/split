import { execFile } from 'node:child_process';
import { randomUUID as uuid } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import pg from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import type { BillInput, Changes, Snapshot } from '../../shared/api';
import { splitEqually } from '../../shared/money/split';
import { LEFT_OUT, ORDER, backupStream, restore } from '../../db/backup';
import { findMismatches } from '../../server/balances';
import { keepBackups, listBackups, saveBackup } from '../../server/backupStore';
import { config } from '../../server/config';
import { getPool, wrap } from '../../server/db';
import { putFile } from '../../server/files';
import { startApp, type App } from './helpers';

type User = Awaited<ReturnType<App['user']>>;
let app: App;
let owner: User, asha: User;
let group: string;
const made: string[] = [];
const today = new Date().toISOString().slice(0, 10);

const input = (total: number, over: Partial<BillInput> = {}): BillInput => ({
  title: 'Dinner', total, date: today, category: 'food', groupId: group, payers: [{ id: owner.id, amount: total }], participants: [owner.id, asha.id], method: 'equal', input: {}, shares: splitEqually(total, [owner.id, asha.id]), ...over,
});
const run = async (secret?: string) => {
  const r = await app.raw('GET', '/jobs/nightly', { headers: { 'x-forwarded-for': uuid(), ...(secret === undefined ? {} : { authorization: secret }) } });
  return { status: r.status, body: (await r.json()) as { ok: boolean; steps: Record<string, any> } };
};
const system = async (code: string) => (await app.db.q("select data from activity where person_id = $1 and kind = 'system' and data->>'code' = $2", [owner.id, code])).map(r => r.data);
async function emptyDatabase() {
  const [base, name] = [inject('pgUrl'), 't_' + uuid().replaceAll('-', '')];
  const c = new pg.Client(base + 'postgres');
  await c.connect();
  await c.query(`create database ${name} template ${inject('template')} strategy file_copy`);
  await c.end();
  made.push(name);
  return base + name;
}
async function backupNow() {
  const c = await getPool().connect();
  try { return await saveBackup(backupStream(c)); } finally { c.release(); }
}

beforeAll(async () => {
  app = await startApp();
  owner = await app.user('Owner', { email: 'owner@example.com' });
  asha = await app.user('Asha');
  await app.db.q('insert into contacts (owner_id, person_id) values ($1, $2)', [owner.id, asha.id]);
  group = uuid();
  const { person: ravi } = await owner.post('/people', { name: 'Ravi' });
  await owner.post('/groups', { id: group, name: 'Goa', type: 'travel', memberIds: [asha.id, ravi.id] });
  const { bill } = await owner.post('/bills', { id: uuid(), bill: input(100000, { note: 'Two\nlines, a \u2028 rare one, "quotes" and 🍛', participants: [owner.id, asha.id, ravi.id], shares: splitEqually(100000, [owner.id, asha.id, ravi.id]) }) });
  await asha.post(`/bills/${bill.id}/reply`, { reply: 'question', text: 'For what?', version: 1 });
  await owner.post(`/bills/${bill.id}/links`, { personId: ravi.id });
  await owner.post('/bills', { id: uuid(), bill: input(50000, { groupId: null }) });
  for (const [scope, confirm] of [[group, true], ['direct', false]] as const) {
    const { payment } = await asha.post('/payments', { id: uuid(), payment: { from: asha.id, to: owner.id, amount: 1234, method: 'upi', date: today, allocations: [{ scope, amount: 1234 }] } });
    if (confirm) await owner.post(`/payments/${payment.id}/decide`, { confirm });
  }
});
afterAll(async () => {
  const c = new pg.Client(inject('pgUrl') + 'postgres');
  await c.connect();
  for (const name of made) await c.query(`drop database if exists ${name} with (force)`);
  await c.end();
});

it('answers only to the secret', async () => {
  for (const s of [undefined, '', 'cron', 'Bearer', 'Bearer cro', 'Bearer cronn', 'bearer cron']) expect((await run(s)).status, s).toBe(404);
  const { status, body } = await run('Bearer cron');
  expect(status).toBe(200);
  expect(body).toMatchObject({ ok: true, steps: { check: { mismatches: 0 }, backup: { copies: 1 }, cleanup: {}, usage: {} } });
  expect(JSON.stringify(body)).not.toMatch(/Owner|Asha|Ravi|example\.com|Dinner|1234/);
  expect(await system('nightly-failed')).toEqual([]);
});

it('puts a backup back exactly, with the same balances, through the real command', async () => {
  const path = await backupNow();
  const file = resolve(config.localFiles, path);
  const text = gunzipSync(await readFile(file)).toString();
  expect(text).not.toContain('"t":"changes"');
  expect(text).not.toContain('"t":"push_tokens"');

  const url = await emptyDatabase();
  const command = (arg: string) => new Promise<{ code: number; out: string }>(done => {
    execFile(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/restore.ts', arg], { env: { ...process.env, DATABASE_URL: url, DATABASE_URL_UNPOOLED: url } }, (e, out, err) => done({ code: e ? 1 : 0, out: out + err }));
  });
  const first = await command(file);
  expect(first).toMatchObject({ code: 0, out: expect.stringContaining('every balance matches') });

  const c = new pg.Client(url);
  await c.connect();
  for (const t of ORDER) {
    const all = `select to_jsonb(x) r from ${t} x order by to_jsonb(x)::text`;
    const [a, b] = [(await app.db.q(all)).map(r => r.r), (await c.query(all)).rows.map(r => r.r)];
    // Every phone is made to load everything again.
    if (t === 'feed') expect(b.map(r => r.rev - 1000000).sort()).toEqual(a.map(r => r.rev).sort());
    // Phones and links that were ended after the backup must not come back to life.
    else if (['sessions', 'links', 'invites'].includes(t)) {
      const end = t === 'sessions' ? 'ended_at' : 'cancelled_at';
      expect(b.map(r => ({ ...r, [end]: null })), t).toEqual(a.map(r => ({ ...r, [end]: null })));
      expect(b.every(r => r[end] || r.used_at), t).toBe(true);
    } else expect(b, t).toEqual(a);
  }
  expect((await c.query('select count(*) n from bill_payers')).rows[0].n).toBeGreaterThan(1);
  expect(await findMismatches(wrap(c))).toEqual([]);
  // New rows can be added after the old ones.
  await c.query("insert into app_events (name) values ('opened')");
  await c.end();

  // It now holds people's data, so it is never overwritten.
  expect(await command(file)).toMatchObject({ code: 1, out: expect.stringContaining('not empty') });
}, 60000);

it('refuses a damaged or incomplete backup and saves nothing', async () => {
  const text = gunzipSync(await readFile(resolve(config.localFiles, await backupNow()))).toString();
  const url = await emptyDatabase();
  const broken = async (s: string | Buffer) => {
    const f = resolve(config.localFiles, 'broken.gz');
    await mkdir(dirname(f), { recursive: true });
    await writeFile(f, typeof s === 'string' ? gzipSync(s) : s);
    return restore(url, f, async c => { if ((await findMismatches(wrap(c))).length) throw new Error('wrong balances'); });
  };
  await expect(broken(text.replace('{"end":1}\n', ''))).rejects.toThrow('not complete');
  await expect(broken('hello')).rejects.toThrow();
  await expect(broken('{"a":1}\n')).rejects.toThrow('not a Split backup');
  await expect(broken(gzipSync(text).subarray(0, 900))).rejects.toThrow();
  // One lost line of a bill, or one changed balance, is noticed too.
  await expect(broken(text.split('\n').filter((l, i, all) => i !== all.findIndex(x => x.startsWith('{"t":"bill_shares"'))).join('\n'))).rejects.toThrow('add up');
  await expect(broken(text.replace(/("t":"balances".*?"amount": )(-?\d+)/, (_, a, n) => a + (Number(n) + 1)))).rejects.toThrow('wrong balances');
  await expect(restore(url, resolve('nothing-here.gz'))).rejects.toThrow('ENOENT');
  const c = new pg.Client(url);
  await c.connect();
  expect((await c.query('select count(*) n from people')).rows[0].n).toBe(0);
  await c.end();
});

it('knows every table, so a new one cannot be forgotten', async () => {
  const have = (await app.db.q("select table_name n from information_schema.tables where table_schema = 'public'")).map(r => r.n).sort();
  expect([...ORDER, ...LEFT_OUT].sort()).toEqual(have);
});

it('stays consistent while people are saving', async () => {
  let busy = true;
  const saving = Promise.all([owner, asha].map(async u => { while (busy) await u.post('/bills', { id: uuid(), bill: input(1001) }); }));
  const got = [];
  for (let i = 0; i < 5; i++) got.push((await run('Bearer cron')).body.steps.check);
  busy = false;
  await saving;
  expect(got).toEqual(Array(5).fill({ mismatches: 0 }));
});

it('keeps one copy a day, for the last seven days', async () => {
  const from = Date.UTC(2020, 0, 1);
  for (let d = 0; d < 9; d++) for (const hour of [1, 5]) {
    const c = await getPool().connect();
    try { await saveBackup(backupStream(c), new Date(from + d * 86_400_000 + hour * 3_600_000)); } finally { c.release(); }
  }
  const kept = await keepBackups(7);
  expect(kept).toHaveLength(7);
  expect(kept[0].path).toContain(new Date().toISOString().slice(0, 10));
  expect(kept.slice(1).map(k => k.path.slice(8, 21))).toEqual([9, 8, 7, 6, 5, 4].map(d => `2020-01-0${d}/05`));
  expect(await listBackups()).toEqual(kept);
});

it('tells the owner about a wrong balance, once a day, and does not repair it', async () => {
  await app.db.q("update balances set amount = amount + 1 where scope = 'direct'");
  for (let i = 0; i < 2; i++) expect((await run('Bearer cron')).body.steps.check).toEqual({ mismatches: 1 });
  expect(await system('mismatch')).toHaveLength(1);
  expect(await findMismatches(app.db)).toEqual(['direct']);
  expect(await app.db.one("select 1 x from activity where person_id = $1 and kind = 'system'", [asha.id])).toBeNull();
  await app.db.q("update balances set amount = amount - 1 where scope = 'direct'");
});

it('one failed step does not stop the others', async () => {
  await app.db.q('create table forgotten (id int)');
  const { status, body } = await run('Bearer cron');
  expect(status).toBe(500);
  expect(body).toMatchObject({ ok: false, steps: { check: { mismatches: 0 }, backup: { failed: 'backup-table' }, cleanup: { sessions: 0 }, usage: { uploads: expect.any(Number) } } });
  expect((await system('nightly-failed'))[0].text).toContain('backup');
  await app.db.q('drop table forgotten');
  expect((await run('Bearer cron')).status).toBe(200);
});

it('removes only what is old and no longer needed', async () => {
  const image = async (age: string, over: { bill?: string; removed?: string } = {}) => {
    const path = await putFile('receipts', new Uint8Array(10), 'image/png', 'png');
    await app.db.q(
      'insert into receipts (id, uploaded_by, path, mime, bytes, created_at, bill_id, removed_at) values ($1, $2, $3, \'image/png\', 10, now() - $4::interval, $5, now() - $6::interval)',
      [uuid(), owner.id, path, age, over.bill ?? null, over.removed ?? null],
    );
    return () => existsSync(resolve(config.localFiles, path));
  };
  const billId = (await app.db.one('select id from bills limit 1'))!.id;
  const [fresh, lost, used, justRemoved, longRemoved] = [await image('1 day'), await image('3 days'), await image('90 days', { bill: billId }), await image('90 days', { bill: billId, removed: '29 days' }), await image('90 days', { bill: billId, removed: '31 days' })];

  const add = (days: number) => app.db.q("insert into sessions (id, token_hash, user_id, device, expires_at, ended_at) values ($1, $2, (select id from users where person_id = $3), 'Old', now() + interval '60 days', now() - $4 * interval '1 day')", [uuid(), uuid(), asha.id, days]);
  await add(29); await add(31);
  await app.db.q("insert into changes (id, person_id, created_at) values ($1, $2, now() - interval '31 days')", [uuid(), asha.id]);
  await app.db.q("insert into app_events (name, at) values ('opened', now() - interval '91 days')");
  await app.db.q("insert into rate_limits values ('ip-x:GET /api/open/:code/60', 5, 1), ('match:x/86400', floor(extract(epoch from now()) / 86400), 1)");
  await app.db.q("update links set expires_at = now() - interval '61 days'");
  await app.db.q("insert into invites (id, code_hash, from_person, expires_at, used_at) values ($1, 'a', $3, now() + interval '9 days', now() - interval '61 days'), ($2, 'b', $3, now() + interval '9 days', now() - interval '59 days')", [uuid(), uuid(), owner.id]);

  // Asha's phone was last open long ago. The oldest updates are gone, so it is told to load everything again.
  const { rev } = (await asha.get('/snapshot')) as Snapshot;
  const old = rev - 3;
  await app.db.q("update feed_items set at = now() - interval '15 days' where person_id = $1 and rev = $2", [asha.id, old]);

  expect((await run('Bearer cron')).body.steps.cleanup).toMatchObject({ sessions: 1, changes: 1, events: 1, limits: 1, links: 1, invites: 1, images: 2 });
  expect([fresh(), lost(), used(), justRemoved(), longRemoved()]).toEqual([true, false, true, true, false]);
  expect((await app.db.one('select count(*) n, min(rev) first from feed_items where person_id = $1', [asha.id]))).toMatchObject({ first: old + 1 });
  const since = (n: number): Promise<Changes> => asha.get('/changes?since=' + n);
  expect((await since(old - 1)).reset).toBe(true);
  expect((await since(old)).reset).toBeUndefined();
  expect((await since(old)).items.length).toBeGreaterThan(0);
  // Asha is still signed in, and a second night finds nothing.
  expect((await run('Bearer cron')).body.steps.cleanup).toMatchObject({ sessions: 0, changes: 0, limits: 0, updates: 0, images: 0 });
});

it('warns the owner once a week when a free limit is 70% used', async () => {
  expect(await system('limit-uploads')).toEqual([]);
  await app.db.q("insert into receipts (id, uploaded_by, path, mime, bytes) select gen_random_uuid(), $1, 'receipts/none', 'image/png', 600000 from generate_series(1, 1400)", [owner.id]);
  const { body } = await run('Bearer cron');
  expect(body.steps.usage.uploads).toBeGreaterThanOrEqual(70);
  expect(body.steps.usage.files).toBeGreaterThanOrEqual(70);
  await run('Bearer cron');
  expect([(await system('limit-uploads')).length, (await system('limit-files')).length, (await system('limit-database')).length]).toEqual([1, 1, 0]);
  await app.db.q("update activity set created_at = now() - interval '7 days' where kind = 'system'");
  await run('Bearer cron');
  expect(await system('limit-uploads')).toHaveLength(2);
});
