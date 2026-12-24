import { db } from './db';
import { Fail } from './errors';
import { sha256 } from './ids';

/** Counts calls in fixed windows. Kept in the database, so it works across servers. */
export async function limit(key: string, max: number, seconds = 60, message = 'That is a lot of requests. Wait a minute and try again') {
  const bucket = Math.floor(Date.now() / 1000 / seconds);
  const r = await db.one<{ count: number }>(
    'insert into rate_limits (key, bucket, count) values ($1, $2, 1) on conflict (key, bucket) do update set count = rate_limits.count + 1 returning count',
    [`${key}/${seconds}`, bucket],
  );
  if (r!.count > max) throw new Fail('too-many', message);
}

/** The same in memory. Not shared between servers, which is fine for cheap reads: it only stops a phone that runs wild. */
const seen = new Map<string, number>();
let minute = 0;
export function limitLight(key: string, max: number) {
  const now = Math.floor(Date.now() / 60_000);
  if (now !== minute) { minute = now; seen.clear(); }
  const n = (seen.get(key) ?? 0) + 1;
  seen.set(key, n);
  if (n > max) throw new Fail('too-many', 'That is a lot of requests. Wait a minute and try again');
}

/** A stand-in for the caller's address, so the address itself is never stored. */
export const clientKey = (req: Request) => 'ip-' + sha256((req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0] ?? 'local') + new Date().toISOString().slice(0, 10)).slice(0, 20);
