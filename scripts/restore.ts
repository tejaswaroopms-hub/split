import { existsSync } from 'node:fs';
import { Readable } from 'node:stream';
import { restore } from '../db/backup';
import { findMismatches } from '../server/balances';
import { wrap } from '../server/db';
import { readFile } from '../server/files';

/**
 * Puts a daily backup into an EMPTY database.
 *   DATABASE_URL=... npm run migrate
 *   DATABASE_URL=... npx tsx scripts/restore.ts backup.jsonl.gz
 * The file is one on this computer, or a name in the private store such as backups/2026-12-24/... (needs BLOB_READ_WRITE_TOKEN).
 * It refuses a database that already has rows, saves everything or nothing, and checks every balance before it saves.
 */
const file = process.argv[2];
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!file || !url) {
  console.error('Use: DATABASE_URL=... npx tsx scripts/restore.ts FILE');
  process.exit(1);
}
try {
  let from: string | Readable = file;
  if (!existsSync(file)) {
    const body = await readFile(file);
    if (!body) throw new Error('The backup file was not found');
    from = Readable.fromWeb(new Response(body).body as never);
  }
  const count = await restore(url, from, async c => {
    const wrong = await findMismatches(wrap(c));
    if (wrong.length) throw new Error(`The balances do not match the bills in ${wrong.length} place(s). Nothing was saved`);
    // The backup remembers phones and links that may have been signed out or cancelled since. Everyone signs in again, and links are made again.
    await c.query('update sessions set ended_at = coalesce(ended_at, now())');
    await c.query('update links set cancelled_at = coalesce(cancelled_at, now())');
    await c.query('update invites set cancelled_at = coalesce(cancelled_at, now()) where used_at is null');
    await c.query('delete from push_tokens');
  });
  console.log('Restored, and every balance matches the bills. Everyone has to sign in again');
  for (const [table, rows] of Object.entries(count)) console.log(`  ${table}: ${rows}`);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
