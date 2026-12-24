import { existsSync } from 'node:fs';
import pg from 'pg';
import { createServer, preview } from 'vite';
import { migrate } from '../db/migrate';
import { startPg } from './pg';

/**
 * npm run dev               the app with a local database, on http://localhost:5173
 * npm run dev -- --preview  the built app (needs npm run build first), with offline support, on :4173
 * --port N --fresh          another port, or a throwaway database (used by the journeys in tests/e2e)
 */
const has = (f: string) => process.argv.includes(f);
const port = has('--port') ? Number(process.argv[process.argv.indexOf('--port') + 1]) : undefined;
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

let db: Awaited<ReturnType<typeof startPg>> | null = null;
if (!process.env.DATABASE_URL) {
  db = await startPg(has('--fresh') ? `.local/pg-${port ?? 'fresh'}-${process.pid}` : '.local/pg', { keep: !has('--fresh') });
  const admin = new pg.Client(db.url('postgres'));
  await admin.connect();
  if (!(await admin.query("select 1 from pg_database where datname = 'split'")).rowCount) await admin.query('create database split');
  await admin.end();
  process.env.DATABASE_URL = db.url('split');
}
process.env.SPLIT_TEST_AUTH ??= '1';
process.env.OWNER_EMAILS ??= 'owner@example.com';
process.env.PRIVACY_CONTACT ??= 'privacy@example.com';
await migrate(process.env.DATABASE_URL!, console.log);

if (has('--preview')) (await preview({ preview: { port, strictPort: !!port, host: '127.0.0.1' } })).printUrls();
else {
  const s = await createServer({ server: { port, strictPort: !!port, host: '127.0.0.1' } });
  await s.listen();
  s.printUrls();
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void db?.stop().finally(() => process.exit(0)));
