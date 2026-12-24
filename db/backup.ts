import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { createGunzip, createGzip } from 'node:zlib';
import pg from 'pg';

/**
 * A backup is a compressed text file. The first line says which migrations the database had. Every other line is one row:
 * {"t":"bills","r":{...}}. It is read from one moment in time, so a bill and its shares always fit together.
 */

/**
 * Tables that are not copied, and why.
 * changes: saved answers may hold private links. push_tokens: addresses of phones, which register again by themselves.
 * rate_limits and feed_items: only useful for minutes or days. migrations: the new database has its own.
 */
export const LEFT_OUT = ['changes', 'push_tokens', 'rate_limits', 'feed_items', 'migrations'];

/** Every table comes after the tables it points to, so rows can be put back in this order. */
export const ORDER = [
  'people', 'users', 'allowed_emails', 'sessions', 'directory', 'contacts', 'blocks', 'reports', 'groups', 'group_members', 'invites',
  'bills', 'bill_payers', 'bill_shares', 'bill_history', 'disputes', 'bill_comments', 'payments', 'payment_parts', 'payment_history', 'receipts',
  'simplify_plans', 'balances', 'links', 'activity', 'mutes', 'feed', 'app_events',
];

type Client = Pick<pg.ClientBase, 'query'>;
const quote = (s: string) => pg.escapeIdentifier(s);

async function tablesOf(c: Client): Promise<string[]> {
  return (await c.query("select table_name n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'")).rows.map(r => r.n as string);
}

/** A new table must be put in one of the two lists above, or no backup is made. Better a loud failure than a silent gap. */
function assertAllKnown(tables: string[]) {
  const unknown = tables.filter(t => !ORDER.includes(t) && !LEFT_OUT.includes(t));
  if (unknown.length) throw Object.assign(new Error('Add these tables to db/backup.ts: ' + unknown.join()), { code: 'backup-table' });
}

const STEP = 500;

/** The lines of a backup. `c` must be a connection of its own: this holds one read-only transaction until the end. */
async function* lines(c: Client): AsyncGenerator<string> {
  await c.query('begin isolation level repeatable read read only');
  try {
    assertAllKnown(await tablesOf(c));
    const names = (await c.query('select name from migrations order by name')).rows.map(r => r.name);
    yield JSON.stringify({ split: 1, at: new Date().toISOString(), migrations: names }) + '\n';
    for (const t of ORDER) {
      await c.query(`declare rows no scroll cursor for select to_jsonb(x)::text r from ${quote(t)} x`);
      for (;;) {
        const { rows } = await c.query(`fetch ${STEP} from rows`);
        if (!rows.length) break;
        yield rows.map(r => `{"t":"${t}","r":${r.r}}\n`).join('');
      }
      await c.query('close rows');
    }
    // The last line proves that the file is complete.
    yield '{"end":1}\n';
  } finally {
    await c.query('rollback').catch(() => {});
  }
}

/** The whole backup as a compressed stream, a small part at a time. */
export function backupStream(c: Client): Readable {
  const from = Readable.from(lines(c));
  const zip = createGzip();
  from.on('error', e => zip.destroy(e));
  zip.on('close', () => from.destroy());
  return from.pipe(zip);
}

/** Splits only at real line ends. Node's own reader also splits at rare characters that people can type in a note. */
async function* byLine(from: Readable): AsyncGenerator<string> {
  let rest = '';
  for await (const part of from.setEncoding('utf8')) {
    const all = (rest + part).split('\n');
    rest = all.pop()!;
    yield* all;
  }
  if (rest) yield rest;
}

interface Line { t?: string; r?: Record<string, unknown>; split?: number; migrations?: string[]; end?: number }

/**
 * Puts a backup into an empty, migrated database. Everything goes in, or nothing does.
 * `check` runs inside the same transaction, before it is saved.
 */
export async function restore(url: string, file: string | Readable, check?: (c: pg.Client) => Promise<void>): Promise<Record<string, number>> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const count: Record<string, number> = {};
  try {
    await c.query('begin');
    const tables = (await tablesOf(c)).filter(t => t !== 'migrations');
    if (!tables.includes('people')) throw new Error('This database has no tables yet. Run "npm run migrate" on it first');
    assertAllKnown(tables);
    // Nobody can start using it in the middle.
    await c.query(`lock table ${tables.map(quote).join(', ')} in access exclusive mode`);
    for (const t of tables) if ((await c.query(`select 1 from ${quote(t)} limit 1`)).rowCount) throw new Error(`This database is not empty (${t} has rows). A backup only goes into an empty one`);

    const source = typeof file === 'string' ? createReadStream(file) : file;
    // A missing file is refused here, before anything is read.
    if (typeof file === 'string') await once(source, 'open');
    const zip = createGunzip();
    source.on('error', e => zip.destroy(e));
    let table = '';
    let rows: Record<string, unknown>[] = [];
    let state: 'start' | 'rows' | 'end' = 'start';
    const save = async () => {
      if (!rows.length) return;
      const columns = Object.keys(rows[0]).map(quote).join(', ');
      await c.query(`insert into ${quote(table)} (${columns}) overriding system value select ${columns} from jsonb_populate_recordset(null::${quote(table)}, $1::jsonb)`, [JSON.stringify(rows)]);
      count[table] = (count[table] ?? 0) + rows.length;
      rows = [];
    };
    for await (const text of byLine(source.pipe(zip))) {
      const line = JSON.parse(text) as Line;
      if (state === 'start') {
        if (line.split !== 1) throw new Error('This is not a Split backup');
        const have = new Set((await c.query('select name from migrations')).rows.map(r => r.name));
        const missing = (line.migrations ?? []).filter(m => !have.has(m));
        if (missing.length) throw new Error('This backup is from a newer version of Split. Missing here: ' + missing.join());
        state = 'rows';
      } else if (line.end) {
        await save();
        state = 'end';
      } else {
        if (!line.t || !line.r || !ORDER.includes(line.t)) throw new Error('This backup has a line that cannot be read');
        // People point to each other, so they all go in together.
        if (line.t !== table || (rows.length >= STEP && table !== 'people')) await save();
        table = line.t;
        rows.push(line.r);
      }
    }
    if (state !== 'end') throw new Error('This backup is not complete');

    await c.query("select setval(pg_get_serial_sequence('app_events', 'id'), coalesce((select max(id) from app_events), 0) + 1, false)");
    // Phones may remember newer updates than this backup has. A big step makes every one of them load everything again.
    await c.query('update feed set rev = rev + 1000000');
    await check?.(c);
    await c.query('commit');
    return count;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}
