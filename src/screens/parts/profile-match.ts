import type { Person } from '../../../shared/api';
import { matchContacts } from '../../data/actions';
import { toProblem } from '../../data/api';
import { cell } from '../../data/cell';
import { onForget } from '../../data/core';
import { idb } from '../../data/idb';
import { fingerprint, type Contact } from '../../device/contacts';

/**
 * Which contacts are on Split. Only fingerprints of emails are sent, and the answer stays on this phone.
 * The server checks 1,000 emails a day for each person, so an answer is kept for a day.
 */
interface Match { at: number; /** email: the person on Split, or null when nobody has it. */ of: Record<string, Person | null> }
const KEY = 'contacts-on';
const DAY = 86_400_000;
const LIMIT = 1000;
const match = cell<Match | null>(null);
const busy = cell(false);
const problem = cell('');
export const useMatch = () => ({ of: match.use()?.of, busy: busy.use(), problem: problem.use() });

const keep = (m: Match | null) => { match.set(m); void (m ? idb.put('kv', KEY, m) : idb.del('kv', KEY)).catch(() => {}); };
export const forgetMatch = () => { problem.set(''); keep(null); };
onForget(() => { match.set(null); problem.set(''); });

const emailsOf = (c: Contact) => c.emails ?? (c.email ? [c.email] : []);
export const personOf = (of: Match['of'] | undefined, c: Contact) => { for (const e of emailsOf(c)) if (of?.[e]) return of[e]!; return undefined; };

/** Checks the emails we have no answer for. `again` asks about everyone who was not found. */
export async function check(list: Contact[], again = false) {
  if (busy.get()) return;
  busy.set(true);
  problem.set('');
  try {
    const old = match.get() ?? (await idb.get<Match>('kv', KEY).catch(() => undefined)) ?? null;
    const known = old && !again && Date.now() - old.at < DAY ? old : { at: Date.now(), of: Object.fromEntries(Object.entries(old?.of ?? {}).filter(([, p]) => p)) };
    match.set(known);
    // Everyone's best email first, then their other ones.
    const all = [...new Set([...list.flatMap(c => emailsOf(c).slice(0, 1)), ...list.flatMap(c => emailsOf(c).slice(1))])].filter(e => known.of[e] === undefined).slice(0, LIMIT);
    for (let i = 0; i < all.length; i += 200) {
      const some = await Promise.all(all.slice(i, i + 200).map(async e => [await fingerprint(e), e] as const));
      const found = new Map((await matchContacts(some.map(s => s[0]))).map(f => [f.hash, f.person]));
      // Kept after every step, so a lost connection does not lose what was found.
      keep({ at: known.at, of: { ...match.get()?.of, ...Object.fromEntries(some.map(([h, e]) => [e, found.get(h) ?? null])) } });
    }
  } catch (e) {
    problem.set(toProblem(e).message);
  } finally {
    busy.set(false);
  }
}
