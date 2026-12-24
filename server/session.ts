import type { AlertKind, Me, Settings } from '../shared/api';
import { config } from './config';
import { db, type Db } from './db';
import { Fail } from './errors';
import { newCode, newId, sha256 } from './ids';
import type { Caller } from './router';
import { PHOTO_MARK, photoUrl } from './visible';

const DAYS = 90;

export const isOwner = (email: string) => config.ownerEmails.includes(email.toLowerCase());

/** On https the name starts with __Host-, so no other site or subdomain can set it. */
const isHttps = (req: Request) => config.onVercel || new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
const cookieName = (req: Request) => (isHttps(req) ? '__Host-split' : 'split');
export const sessionCookie = (req: Request, code: string) =>
  `${cookieName(req)}=${code}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${code ? DAYS * 86400 : 0}${isHttps(req) ? '; Secure' : ''}`;

/** Who is asking, from the cookie. Null when the session is missing, ended or too old. */
export async function readSession(req: Request): Promise<Caller | null> {
  const want = cookieName(req) + '=';
  const code = req.headers.get('cookie')?.split(';').map(c => c.trim()).find(c => c.startsWith(want))?.slice(want.length);
  if (!code) return null;
  const s = await db.one(
    `select s.id, s.user_id, u.person_id, u.email, p.name, s.seen_at < now() - interval '10 minutes' as stale
     from sessions s join users u on u.id = s.user_id join people p on p.id = u.person_id
     where s.token_hash = $1 and s.ended_at is null and s.expires_at > now()`,
    [sha256(code)],
  );
  if (!s) return null;
  // An open app asks every few seconds. Writing this down each time would be wasteful.
  if (s.stale) await db.q('update sessions set seen_at = now() where id = $1', [s.id]);
  return { userId: s.user_id, personId: s.person_id, sessionId: s.id, owner: isOwner(s.email), name: s.name };
}

/** Only the hash is saved, so a copy of the database cannot be used to sign in. */
export async function newSession(tx: Db, userId: string, device: string): Promise<string> {
  const code = newCode();
  await tx.q(`insert into sessions (id, token_hash, user_id, device, expires_at) values ($1, $2, $3, $4, now() + $5 * interval '1 day')`, [newId(), sha256(code), userId, device, DAYS]);
  return code;
}

/** Ends sessions and stops alerts to those phones. */
export async function endSessions(tx: Db, userId: string, o: { only?: string; except?: string } = {}) {
  const ended = await tx.q(
    'update sessions set ended_at = now() where user_id = $1 and ended_at is null and ($2::uuid is null or id = $2) and ($3::uuid is null or id <> $3) returning id',
    [userId, o.only ?? null, o.except ?? null],
  );
  await tx.q('delete from push_tokens where session_id = any($1)', [ended.map(s => s.id)]);
}

export const ALERT_KINDS: AlertKind[] = ['bills', 'edits', 'payments', 'disputes', 'groups'];
/** Saved settings may be older than the app, so gaps are filled in. */
export const fullSettings = (s: Partial<Settings> | null): Settings => ({
  theme: s?.theme ?? 'auto',
  push: { bills: true, edits: true, payments: true, disputes: true, groups: true, ...s?.push },
  quiet: s?.quiet ?? null,
});

export async function loadMe(db: Db, personId: string): Promise<Me> {
  const r = await db.one(`select u.*, p.name, ${PHOTO_MARK} photo, p.color from users u join people p on p.id = u.person_id where u.person_id = $1`, [personId]);
  if (!r) throw new Fail('signed-out', 'Please sign in again');
  return {
    personId, name: r.name, email: r.email, photo: photoUrl(personId, r.photo), color: r.color, upi: r.upi ?? undefined,
    setupDone: r.setup_done, findable: r.findable, linksShowUpi: r.links_show_upi, settings: fullSettings(r.settings), owner: isOwner(r.email),
  };
}
