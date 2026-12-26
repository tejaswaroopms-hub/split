import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const dir = join(fileURLToPath(new URL('.', import.meta.url)), 'migrations');

/** Applies new files in db/migrations, in order, each one completely or not at all. */
export async function migrate(url: string, log: (s: string) => void = () => {}) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('select pg_advisory_lock(724001)');
    await c.query('create table if not exists migrations (name text primary key, at timestamptz not null default now())');
    const done = new Set((await c.query('select name from migrations')).rows.map(r => r.name));
    for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await c.query('begin');
      try {
        await c.query(readFileSync(join(dir, f), 'utf8'));
        await c.query('insert into migrations (name) values ($1)', [f]);
        await c.query('commit');
        log('applied ' + f);
      } catch (e) {
        await c.query('rollback');
        throw e;
      }
    }
  } finally {
    await c.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Migrations need a direct connection, not Neon's pooled one.
  const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL first');
  await migrate(url, console.log);
  console.log('Database is up to date');
}
