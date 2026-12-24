import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config';
import { removeFile } from './files';

/** Keeps the daily copies in the same private store as the receipts, in backups/YYYY-MM-DD/. */

const FOLDER = 'backups/';
const blob = () => import('@vercel/blob');

export async function saveBackup(body: Readable, now = new Date()): Promise<string> {
  const [day, time] = now.toISOString().split('T');
  // The time makes the newest one of a day easy to find. The rest cannot be guessed.
  const path = `${FOLDER}${day}/${time.slice(0, 8).replaceAll(':', '')}-${randomBytes(16).toString('hex')}.jsonl.gz`;
  if (config.blobToken) {
    await (await blob()).put(path, body, { access: 'private', token: config.blobToken, contentType: 'application/gzip', addRandomSuffix: false });
    return path;
  }
  const to = resolve(config.localFiles, path);
  await mkdir(dirname(to), { recursive: true });
  // A half-written file never gets the real name.
  try {
    await pipeline(body, createWriteStream(to + '.part'));
    await rename(to + '.part', to);
  } catch (e) {
    await rm(to + '.part', { force: true });
    throw e;
  }
  return path;
}

/** Newest first. */
export async function listBackups(): Promise<{ path: string; bytes: number }[]> {
  const found: { path: string; bytes: number }[] = [];
  if (config.blobToken) {
    const { list } = await blob();
    let cursor: string | undefined;
    do {
      const r = await list({ prefix: FOLDER, cursor, token: config.blobToken });
      found.push(...r.blobs.map(b => ({ path: b.pathname, bytes: b.size })));
      cursor = r.hasMore ? r.cursor : undefined;
    } while (cursor);
  } else {
    const { stat } = await import('node:fs/promises');
    const root = resolve(config.localFiles, FOLDER);
    for (const name of await readdir(root, { recursive: true }).catch(() => [] as string[])) {
      if (name.endsWith('.jsonl.gz')) found.push({ path: FOLDER + name.replaceAll('\\', '/'), bytes: (await stat(resolve(root, name))).size });
    }
  }
  return found.sort((a, b) => (a.path < b.path ? 1 : -1));
}

/** Keeps the newest copy of each of the last `days` days that have one, and removes the others. Returns what is left. */
export async function keepBackups(days: number): Promise<{ path: string; bytes: number }[]> {
  const kept = new Map<string, { path: string; bytes: number }>();
  const old: string[] = [];
  for (const b of await listBackups()) {
    const day = b.path.split('/')[1];
    if (kept.has(day) || kept.size >= days) old.push(b.path);
    else kept.set(day, b);
  }
  for (const path of old) await removeFile(path);
  return [...kept.values()];
}
