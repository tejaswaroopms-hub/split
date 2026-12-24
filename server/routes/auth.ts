import { waitUntil } from '@vercel/functions';
import { z } from 'zod';
import type { Access, PublicConfig, Session } from '../../shared/api';
import { allowedCount, lockAccess } from '../access';
import { sendAlerts } from '../alerts';
import { change, inFlight, type Note } from '../change';
import { config } from '../config';
import { db, type Db } from '../db';
import { Fail, invalid, notAllowed, notFound } from '../errors';
import { requireAppCheck, verifyGoogle } from '../google';
import { changeId, cleanEmail, emailHash, id, newCode, newId, sha256 } from '../ids';
import { tell } from '../notify';
import { del, get, post, type Route } from '../router';
import { endSessions, isOwner, loadMe, newSession, sessionCookie } from '../session';
import { cleanName, clip } from '../text';
import { transaction } from '../transaction';

export { readSession } from '../session';

const email = z.email('Enter a valid email').max(200);
const signIn = z.object({
  idToken: z.string().max(5000).optional(),
  test: z.object({ email, name: z.string().max(200) }).optional(),
  inviteCode: z.string().max(100).optional(),
  device: z.string().max(200).optional(),
});

const ownerPeople = async (tx: Db) => (await tx.q('select person_id from users where email_hash = any($1)', [config.ownerEmails.map(emailHash)])).map(u => u.person_id as string);

/** Puts a stranger on the waiting list and tells the owner once. */
async function askToJoin(tx: Db, who: { email: string; name: string }, inviteCode?: string): Promise<Note[]> {
  const hash = emailHash(who.email);
  if (await tx.one('select 1 from allowed_emails where email_hash = $1', [hash])) return [];
  const invite = inviteCode ? await tx.one('select from_person from invites where code_hash = $1 and used_at is null and cancelled_at is null and expires_at > now()', [sha256(inviteCode)]) : null;
  // Anyone with a Google account can knock. Do not let them fill the database.
  if (!invite && (await tx.one("select count(*) n from allowed_emails where status = 'waiting'"))!.n >= 300) return [];
  await tx.q("insert into allowed_emails (email_hash, email, name, status, invited_by) values ($1, $2, $3, 'waiting', $4)", [hash, who.email, who.name, invite?.from_person ?? null]);
  return (await ownerPeople(tx)).map(to => ({ to, kind: 'access-asks', needsAction: true, data: { name: who.name, email: who.email, emailHash: hash } }));
}

/** The account for a checked Google sign-in. Made on the first visit. */
async function openAccount(tx: Db, who: { uid: string; email: string; name: string }) {
  const hash = emailHash(who.email);
  const old = await tx.one('select * from users where google_uid = $1 or email_hash = $2 order by google_uid = $1 desc limit 1', [who.uid, hash]);
  if (old) {
    // The same person may come back with a new Google id, or a new address on the same Google account.
    if (old.google_uid !== who.uid || old.email_hash !== hash) {
      if (await tx.one('select 1 from users where email_hash = $1 and id <> $2', [hash, old.id])) throw new Fail('not-allowed', 'This email already belongs to another account');
      await tx.q('delete from directory where person_id = $1', [old.person_id]);
      await tx.q('update users set google_uid = $2, email = $3, email_hash = $4 where id = $1', [old.id, who.uid, who.email, hash]);
    }
    if (old.findable) await tx.q('insert into directory (email_hash, person_id) values ($1, $2) on conflict do nothing', [hash, old.person_id]);
    return { userId: old.id as string, personId: old.person_id as string, isNew: false };
  }
  const [userId, personId] = [newId(), newId()];
  await tx.q("insert into people (id, name, kind, color) values ($1, $2, 'user', $3)", [personId, who.name, parseInt(hash[0], 16) % 4]);
  await tx.q('insert into users (id, person_id, google_uid, email, email_hash) values ($1, $2, $3, $4, $5)', [userId, personId, who.uid, who.email, hash]);
  await tx.q('insert into directory (email_hash, person_id) values ($1, $2)', [hash, personId]);
  return { userId, personId, isNew: true };
}

/** Friends may have added bills for this email before the account existed. Ask about each, once. Nothing moves until they say yes. */
async function billsWaiting(tx: Db, me: string, hash: string): Promise<Note[]> {
  const guests = await tx.q("select g.id, g.created_by from people g join people f on f.id = g.created_by and f.kind = 'user' where g.kind = 'guest' and g.email_hash = $1 and g.merged_into is null order by g.created_at limit 20", [hash]);
  const notes: Note[] = [];
  for (const g of guests) {
    const code = newCode();
    // Only an account with this same email can use it.
    await tx.q("insert into invites (id, code_hash, from_person, person_id, expires_at) values ($1, $2, $3, $4, now() + interval '1 year')", [newId(), sha256(code), g.created_by, g.id]);
    notes.push({ to: me, kind: 'connect-asks', needsAction: true, by: g.created_by, data: { code, personId: g.id } });
  }
  return notes;
}

export const routes: Route[] = [
  get('/config', { public: true }, async (): Promise<PublicConfig> => ({
    firebase: config.firebase, vapidKey: config.vapidKey, appCheckKey: config.appCheckKey, privacyContact: config.privacyContact, testSignIn: config.testSignIn,
  })),

  post('/session', { public: true, perMinute: 60, body: signIn }, async (ctx, b) => {
    await requireAppCheck(ctx.req);
    let who: { uid: string; email: string; name: string };
    if (b.idToken) who = await verifyGoogle(b.idToken);
    else if (b.test && config.testSignIn) who = { uid: 'test-' + cleanEmail(b.test.email), ...b.test };
    else throw invalid('Sign in with Google to continue');
    who.email = cleanEmail(who.email);
    who.name = clip(cleanName(who.name), 60) || clip(who.email.split('@')[0], 60);
    const device = clip(cleanName(b.device ?? ''), 60) || 'Unknown device';
    const owner = isOwner(who.email);
    if (!owner && !config.privacyContact) throw new Fail('closed', 'Split is not open for new sign-ins yet');

    const out = await transaction(async tx => {
      const hash = emailHash(who.email);
      // Two first sign-ins at once take turns, so only one account is made.
      await tx.q('select pg_advisory_xact_lock(hashtextextended($1, 0)), pg_advisory_xact_lock(hashtextextended($2, 0))', ['uid:' + who.uid, 'email:' + hash]);
      if (owner) await tx.q("insert into allowed_emails (email_hash, email, name, status) values ($1, $2, $3, 'allowed') on conflict (email_hash) do update set status = 'allowed'", [hash, who.email, who.name]);
      // Held until the end, so a removal at this moment also ends the session made here.
      const access = await tx.one('select status from allowed_emails where email_hash = $1 for update', [hash]);
      if (access?.status !== 'allowed') return { code: null, notes: await tell(tx, await askToJoin(tx, who, b.inviteCode)) };

      await tx.q('update allowed_emails set name = coalesce(name, $2) where email_hash = $1', [hash, who.name]);
      const { userId, personId, isNew } = await openAccount(tx, who);
      const notes: Note[] = [];
      if (await tx.one('select 1 from sessions where user_id = $1 and ended_at is null and expires_at > now()', [userId])) notes.push({ to: personId, kind: 'new-sign-in', data: { device } });
      if (isNew && owner)
        for (const w of await tx.q("select email, name, email_hash from allowed_emails where status = 'waiting' order by created_at"))
          notes.push({ to: personId, kind: 'access-asks', needsAction: true, data: { name: w.name, email: w.email, emailHash: w.email_hash } });
      if (isNew) notes.push(...(await billsWaiting(tx, personId, hash)));
      const code = await newSession(tx, userId, device);
      return { code, me: await loadMe(tx, personId), notes: await tell(tx, notes) };
    });
    if (out.notes.length) {
      const job: Promise<void> = sendAlerts(null, out.notes).catch(() => {}).finally(() => inFlight.delete(job));
      inFlight.add(job);
      if (config.onVercel) waitUntil(job);
    }
    // The same words for "refused" and "waiting", so nobody learns the owner's decision here.
    if (!out.code) throw new Fail('waiting', 'The owner of Split has to approve your email first. Try again after they say yes');
    ctx.setHeader('set-cookie', sessionCookie(ctx.req, out.code));
    return { me: out.me };
  }),

  del('/session', {}, async ctx => {
    await endSessions(db, ctx.me.userId, { only: ctx.me.sessionId });
    ctx.setHeader('set-cookie', sessionCookie(ctx.req, ''));
    return {};
  }),

  get('/sessions', {}, async ctx => {
    const rows = await db.q('select id, device, created_at, seen_at from sessions where user_id = $1 and ended_at is null and expires_at > now() order by seen_at desc', [ctx.me.userId]);
    return { sessions: rows.map((s): Session => ({ id: s.id, device: s.device, current: s.id === ctx.me.sessionId, createdAt: +s.created_at, seenAt: +s.seen_at })) };
  }),

  post('/sessions/end', { body: z.object({ id: id.optional() }) }, async (ctx, b) => {
    if (b.id && !(await db.one('select 1 from sessions where id = $1 and user_id = $2', [b.id, ctx.me.userId]))) throw notFound();
    await endSessions(db, ctx.me.userId, b.id ? { only: b.id } : { except: ctx.me.sessionId });
    return {};
  }),

  get('/access', {}, async ctx => {
    if (!ctx.me.owner) throw notAllowed();
    const rows = await db.q("select * from allowed_emails order by status = 'waiting' desc, created_at desc");
    return {
      limit: config.maxPeople,
      people: rows.map((r): Access => ({ email: r.email, emailHash: r.email_hash, name: r.name ?? undefined, status: r.status, invitedBy: r.invited_by ?? undefined, at: +(r.decided_at ?? r.created_at) })),
    };
  }),

  post('/access', { body: z.object({ changeId, email, status: z.enum(['allowed', 'waiting', 'refused']) }) }, async (ctx, b) => {
    if (!ctx.me.owner) throw notAllowed();
    const address = cleanEmail(b.email);
    if (isOwner(address) && b.status !== 'allowed') throw notAllowed('The owner cannot be removed');
    return change(ctx.me.personId, b.changeId, async tx => {
      const hash = emailHash(address);
      await lockAccess(tx);
      const old = await tx.one('select status from allowed_emails where email_hash = $1 for update', [hash]);
      if (b.status === 'allowed' && old?.status !== 'allowed' && !isOwner(address) && (await allowedCount(tx)) >= config.maxPeople)
        throw invalid(`Split is full. Up to ${config.maxPeople} people can use it`, 'email');
      await tx.q(
        `insert into allowed_emails (email_hash, email, status, decided_at) values ($1, $2, $3, now())
         on conflict (email_hash) do update set status = $3, decided_at = now()`,
        [hash, address, b.status],
      );
      if (b.status !== 'allowed') {
        const user = await tx.one('select id, person_id from users where email_hash = $1', [hash]);
        if (user) await endSessions(tx, user.id);
        await tx.q('delete from directory where email_hash = $1', [hash]);
      }
      if (b.status !== 'waiting') {
        const done = await tx.q(
          `update activity set done_at = now(), read_at = coalesce(read_at, now())
           where kind = 'access-asks' and needs_action and done_at is null and data->>'emailHash' = $1 returning person_id`,
          [hash],
        );
        tx.touch(done.map(d => d.person_id), 'activity');
      }
      return {};
    });
  }),
];
