import { randomBytes } from 'node:crypto';
import { mkdir, readFile as read, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { config } from './config';

/** Private files: Vercel Blob when it is set up, otherwise a folder on this computer. Nobody can open them by address. */

const local = (path: string) => {
  const root = resolve(config.localFiles);
  const full = resolve(root, path);
  // \ and : mean something only on Windows. Refused everywhere, so the rule is the same on every system.
  if (/[\\:]/.test(path) || !full.startsWith(root + sep)) throw new Error('bad path');
  return full;
};
const blob = () => import('@vercel/blob');

/** Saves a file under a name nobody can guess, and returns that name. */
export async function putFile(folder: string, bytes: Uint8Array, mime: string, ending: string): Promise<string> {
  const path = `${folder}/${randomBytes(24).toString('hex')}.${ending}`;
  if (config.blobToken) {
    await (await blob()).put(path, Buffer.from(bytes), { access: 'private', token: config.blobToken, contentType: mime, addRandomSuffix: false, cacheControlMaxAge: 60 });
  } else {
    const to = local(path);
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, bytes, { flag: 'wx' });
  }
  return path;
}

/** The file as a stream or bytes, ready for a Response. null when it is gone. */
export async function readFile(path: string): Promise<BodyInit | null> {
  if (config.blobToken) {
    const r = await (await blob()).get(path, { access: 'private', token: config.blobToken });
    return r?.statusCode === 200 ? r.stream : null;
  }
  return read(local(path)).then(b => new Uint8Array(b), (e: { code?: string }) => { if (e.code === 'ENOENT') return null; throw e; });
}

export async function removeFile(path: string): Promise<void> {
  if (config.blobToken) await (await blob()).del(path, { token: config.blobToken });
  else await rm(local(path), { force: true });
}
