import EmbeddedPostgres from 'embedded-postgres';
import { chmodSync, cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

const freePort = () => new Promise<number>(done => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); });
});

/** What PostgreSQL said last, to explain a start that failed. */
let said = '';
const make = (databaseDir: string, port: number, keep: boolean, flags: string[]) => new EmbeddedPostgres({
  databaseDir, port, user: 'split', password: 'split', persistent: keep,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: flags, onLog: m => { said = (said + m).slice(-1500); }, onError: () => {},
});

/** Making an empty PostgreSQL folder is slow on Windows, so it is made once and copied after that. */
async function emptyFolder(to: string) {
  const seed = resolve('.local/pg-seed-17');
  if (!existsSync(seed)) {
    mkdirSync(resolve('.local'), { recursive: true });
    const draft = `${seed}-${randomUUID().slice(0, 8)}`;
    await make(draft, 1, true, []).initialise();
    // If another run finished first, use theirs.
    try { renameSync(draft, seed); } catch { rmSync(draft, { recursive: true, force: true }); }
  }
  cpSync(seed, to, { recursive: true });
  // On Linux and Mac, PostgreSQL only starts on a folder that others cannot open. Copying does not keep that.
  chmodSync(to, 0o700);
}

/** A real PostgreSQL on this computer, for building and testing. Nothing is installed system-wide. */
export async function startPg(dir: string, opts: { keep: boolean; port?: number }) {
  const databaseDir = resolve(dir);
  const port = opts.port ?? (await freePort());
  // Test data does not need to survive a power cut, so skip waiting for the disk.
  const pg = make(databaseDir, port, opts.keep, ['-c', 'max_connections=200', ...(opts.keep ? [] : ['-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off'])]);
  if (!existsSync(resolve(databaseDir, 'PG_VERSION'))) await emptyFolder(databaseDir);
  await pg.start().catch((e?: Error) => { throw new Error(`The local PostgreSQL did not start. ${e?.message ?? ''}\n${said}`); });
  const url = (db: string) => `postgresql://split:split@127.0.0.1:${port}/${db}`;
  return {
    url,
    create: (name: string) => pg.createDatabase(name),
    async stop() { await pg.stop(); if (!opts.keep) rmSync(databaseDir, { recursive: true, force: true, maxRetries: 5 }); },
  };
}
