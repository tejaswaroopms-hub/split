import { randomUUID as uuid } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../../server/config';
import { putFile, readFile, removeFile } from '../../server/files';
import { startApp, type App } from './helpers';

let app: App;
type User = Awaited<ReturnType<App['user']>>;
let [tej, asha, meera, stranger]: User[] = [];
const group = uuid();
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (size = 200, seed = 7) => { const b = new Uint8Array(size).fill(seed); b.set(PNG); return b; };

const upload = (who: { cookie?: string }, body: Uint8Array, headers: Record<string, string> = {}) => app.raw('POST', '/receipts', { cookie: who.cookie, body, headers: { 'content-type': 'image/png', 'x-change-id': uuid(), ...headers } });
const add = async (who: User, body = png(), headers = {}) => ((await (await upload(who, body, headers)).json()) as { id: string }).id;
const see = async (who: { cookie?: string }, id: string) => (await app.raw('GET', '/receipts/' + id, { cookie: who.cookie })).status;

async function bill(payer: string, others: string[], groupId: string | null = null) {
  const [id, share] = [uuid(), 1000 / (others.length + 1)];
  await app.db.q(
    `with b as (insert into bills (id, group_id, title, total, date, category, method, created_by) values ($1, $2, 'Dinner', 1000, '2026-12-01', 'food', 'equal', $3)),
     p as (insert into bill_payers values ($1, $3, 1000, 0))
     insert into bill_shares (bill_id, person_id, amount, position) select $1, x, $5, 0 from unnest($4::uuid[]) x`, [id, groupId, payer, [payer, ...others], share]);
  return id;
}

beforeAll(async () => {
  app = await startApp();
  [tej, asha, meera, stranger] = [await app.user('Tej'), await app.user('Asha'), await app.user('Meera'), await app.user('Stranger')];
  await app.db.q("insert into groups (id, name, type, owner_id, created_by) values ($1, 'Goa', 'travel', $2, $2)", [group, tej.id]);
  for (const p of [tej, asha, meera]) await app.db.q("insert into group_members (group_id, person_id, status) values ($1, $2, 'active')", [group, p.id]);
});

describe('uploading', () => {
  it('keeps the image and gives it back exactly, with safe headers', async () => {
    const image = png(5000, 42);
    const id = await add(tej, image, { 'x-upi-ref': '629712345678' });
    const r = await app.raw('GET', '/receipts/' + id, { cookie: tej.cookie });
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).equals(Buffer.from(image))).toBe(true);
    expect(Object.fromEntries(r.headers)).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline; filename="receipt"' });
    expect(r.headers.get('cache-control')).toMatch(/^private/);
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    expect((await app.db.one('select upi_ref, bytes from receipts where id = $1', [id]))).toEqual({ upi_ref: '629712345678', bytes: 5000 });
  });

  it('the same upload sent many times is kept once, with one file', async () => {
    const files = () => readdirSync(config.localFiles + '/receipts').length;
    const [before, change] = [files(), { 'x-change-id': uuid() }];
    const ids = [...await Promise.all([1, 2, 3, 4].map(() => add(tej, png(), change))), await add(tej, png(), change)];
    expect(new Set(ids).size).toBe(1);
    expect(files()).toBe(before + 1);
  });

  it('looks at the bytes, not at the name or type', async () => {
    const bad: Record<string, Uint8Array> = {
      page: new TextEncoder().encode('<html><script>alert(1)</script></html>'), svg: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      gif: new TextEncoder().encode('GIF89a......'), sound: new TextEncoder().encode('RIFF1234WAVEfmt '), empty: new Uint8Array(0),
    };
    for (const [name, body] of Object.entries(bad)) expect((await upload(tej, body)).status, name).toBe(422);
    const webp = new Uint8Array(40); webp.set(new TextEncoder().encode('RIFF1234WEBPVP8 '));
    for (const good of [webp, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])]) expect((await upload(tej, good, { 'content-type': 'text/html' })).status).toBe(200);
  });

  it('refuses large images, missing change IDs, bad references and strangers', async () => {
    expect((await upload(tej, png(400_001))).status).toBe(422);
    expect((await upload(tej, png(400_000))).status).toBe(200);
    expect((await upload(tej, png(), { 'x-change-id': 'x' })).status).toBe(422);
    expect((await upload(tej, png(), { 'x-upi-ref': '12345' })).status).toBe(422);
    expect((await upload({}, png())).status).toBe(401);
    expect((await upload(tej, png(), { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('who can open it', () => {
  it('only the uploader while it belongs to nothing', async () => {
    const id = await add(tej);
    expect([await see(tej, id), await see(asha, id), await see({}, id)]).toEqual([200, 404, 401]);
  });

  it('only people on the bill, not the rest of the group, not even the uploader when they are off it', async () => {
    const id = await add(meera);
    await app.db.q('update receipts set bill_id = $2 where id = $1', [id, await bill(tej.id, [asha.id], group)]);
    expect([await see(tej, id), await see(asha, id), await see(meera, id), await see(stranger, id)]).toEqual([200, 200, 404, 404]);
  });

  it('only the two people of a payment', async () => {
    const [id, pay] = [await add(asha), uuid()];
    await app.db.q("insert into payments (id, from_person, to_person, amount, method, date, status, recorded_by) values ($1, $2, $3, 500, 'upi', '2026-12-01', 'pending', $2)", [pay, asha.id, tej.id]);
    await app.db.q('update receipts set payment_id = $2 where id = $1', [id, pay]);
    expect([await see(asha, id), await see(tej, id), await see(meera, id)]).toEqual([200, 200, 404]);
  });

  it('nobody once it is removed, and odd addresses are simply not found', async () => {
    const id = await add(tej);
    await app.db.q('update receipts set removed_at = now() where id = $1', [id]);
    expect([await see(tej, id), await see(tej, uuid()), await see(tej, 'abc')]).toEqual([404, 404, 404]);
  });
});

it('files never leave their folder', async () => {
  for (const bad of ['../x', '..\\x', '/etc/passwd', 'C:/x', 'a/../../x', '']) await expect(async () => readFile(bad), bad).rejects.toThrow('bad path');
  const path = await putFile('receipts', png(), 'image/png', 'png');
  expect(existsSync(`${config.localFiles}/${path}`)).toBe(true);
  await removeFile(path);
  await removeFile(path);
  expect(await readFile(path)).toBeNull();
});

it('stops at 60 images a day for one person, and at 1,800 a month for everyone', async () => {
  const many = (who: string, n: number, days: number) => app.db.q("insert into receipts (id, uploaded_by, path, mime, bytes, created_at) select gen_random_uuid(), $1, 'x', 'image/png', 1, now() - make_interval(days => $3) from generate_series(1, $2::int)", [who, n, days]);
  await many(meera.id, 60, 0);
  const day = await upload(meera, png());
  expect([day.status, (await day.json()).error.field]).toEqual([429, 'receipt']);
  expect((await upload(asha, png())).status).toBe(200);
  await app.db.q("insert into receipts (id, uploaded_by, path, mime, bytes, created_at) select gen_random_uuid(), $1, 'x', 'image/png', 1, date_trunc('month', now()) from generate_series(1, 1800)", [stranger.id]);
  const month = await upload(asha, png());
  expect(month.status).toBe(429);
  expect((await month.json()).error.message).toContain('without the image');
});
