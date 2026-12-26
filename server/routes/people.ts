import { z } from 'zod';
import type { Person } from '../../shared/api';
import { MAX_PEOPLE } from '../billInput';
import { assertNotBlocked } from '../blocks';
import { change } from '../change';
import { config } from '../config';
import { lockForConnect, openInvite, takeOver } from '../connect';
import { db } from '../db';
import { Fail, invalid, notAllowed, notFound } from '../errors';
import { changeId, emailHash, id, isId, newCode, newId, sha256 } from '../ids';
import { get, patch, post, type Route } from '../router';
import { cleanText, personName } from '../text';
import { PHOTO_MARK, photoUrl, visiblePeople, whoSees } from '../visible';

const hash = z.string().regex(/^[0-9a-f]{64}$/, 'This is not a scrambled email');
const MATCH_PER_DAY = 1000;
const INVITE_DAYS = 30;

const idFrom = (s: string) => {
  if (!isId(s)) throw notFound();
  return s.toLowerCase();
};
async function see(me: string, who: string): Promise<Person> {
  const p = (await visiblePeople(db, me, who))[0];
  if (!p) throw notFound();
  return p;
}
const codeFrom = (s: string) => {
  if (!/^[\w-]{20,64}$/.test(s)) throw new Fail('not-found', 'This invite was not found. Check the link');
  return sha256(s);
};

export const routes: Route[] = [
  post('/people', { body: z.object({ changeId, name: personName, emailHash: hash.optional() }) }, async (ctx, b) => {
    const me = ctx.me.personId;
    const { id: made } = await change(me, b.changeId, async tx => {
      const guest = newId();
      await tx.q("insert into people (id, name, kind, color, created_by, email_hash) values ($1, $2, 'guest', $3, $4, $5)", [guest, b.name, parseInt(guest[0], 16) % 4, me, b.emailHash ?? null]);
      await tx.q('insert into contacts (owner_id, person_id) values ($1, $2)', [me, guest]);
      tx.touch([me], 'person', guest);
      return { id: guest };
    });
    return { person: await see(me, made) };
  }),

  patch('/people/:id', { body: z.object({ changeId, name: personName }) }, async (ctx, b) => {
    const [me, who] = [ctx.me.personId, idFrom(ctx.params.id)];
    if (!(await see(me, who)).mine) throw notAllowed('You can only rename friends you added by name');
    await change(me, b.changeId, async tx => {
      const done = await tx.one("update people set name = $3 where id = $1 and created_by = $2 and kind = 'guest' and merged_into is null returning id", [who, me, b.name]);
      if (!done) throw notFound();
      tx.touch([me, ...(await whoSees(tx, who))], 'person', who);
      return {};
    });
    return { person: await see(me, who) };
  }),

  post('/people/match', { perMinute: 20, body: z.object({ hashes: z.array(hash).max(200, 'Send up to 200 at a time') }) }, async (ctx, b) => {
    const me = ctx.me.personId;
    const hashes = [...new Set(b.hashes)];
    if (!hashes.length) return { found: [] };
    // Every email checked counts, not every request, so nobody can test long lists.
    const used = await db.one(
      'insert into rate_limits (key, bucket, count) values ($1, $2, $3) on conflict (key, bucket) do update set count = rate_limits.count + $3 returning count',
      [`match:${me}/86400`, Math.floor(Date.now() / 86_400_000), hashes.length],
    );
    if (used!.count > MATCH_PER_DAY) throw new Fail('too-many', 'You have checked many contacts today. Try again tomorrow');
    const rows = await db.q(
      `select d.email_hash, p.id, p.name, ${PHOTO_MARK} photo, p.color,
         exists (select 1 from contacts c where c.owner_id = $1 and c.person_id = p.id) friend,
         exists (select 1 from blocks k where k.by_person = $1 and k.person_id = p.id) blocked
       from directory d join people p on p.id = d.person_id
       where d.email_hash = any($2) and p.id <> $1 and not exists (select 1 from blocks k where k.by_person = p.id and k.person_id = $1)`,
      [me, hashes],
    );
    return {
      found: rows.map(r => ({
        hash: r.email_hash as string,
        person: { id: r.id, name: r.name, photo: photoUrl(r.id, r.photo), color: r.color, kind: 'user', friend: r.friend || undefined, blocked: r.blocked || undefined } satisfies Person,
      })),
    };
  }),

  get('/people/:id/photo', { perMinute: 600 }, async ctx => {
    const [me, who] = [ctx.me.personId, idFrom(ctx.params.id)];
    // Seen by those who can see the person, or who could find them by email.
    const may = who === me || (await visiblePeople(db, me, who)).length || (await db.one('select 1 from directory where person_id = $1', [who]));
    const p = may ? await db.one('select photo from people where id = $1', [who]) : null;
    const m = p?.photo?.match(/^data:(image\/(?:webp|jpeg|png));base64,(.+)$/);
    if (!m) throw notFound();
    return new Response(Buffer.from(m[2], 'base64'), { headers: { 'content-type': m[1], 'cache-control': 'private, max-age=31536000, immutable', 'content-security-policy': "default-src 'none'; sandbox" } });
  }),

  post('/people/:id/add', { perMinute: 60, body: z.object({ changeId }) }, async (ctx, b) => {
    const [me, who] = [ctx.me.personId, idFrom(ctx.params.id)];
    if (who === me) throw invalid('This is you');
    await change(me, b.changeId, async tx => {
      const known = (await visiblePeople(tx, me, who))[0];
      if (known) {
        if (known.kind === 'deleted') throw notFound();
        await assertNotBlocked(tx, me, [who]);
      } else if (!(await tx.one('select 1 from directory d where d.person_id = $2 and not exists (select 1 from blocks where by_person = $2 and person_id = $1)', [me, who]))) throw notFound();
      await tx.q('insert into contacts (owner_id, person_id) values ($1, $2) on conflict do nothing', [me, who]);
      tx.touch([me], 'person', who);
      return {};
    });
    return { person: await see(me, who) };
  }),

  // The other person is never told, and nothing they see changes.
  post('/people/:id/block', { body: z.object({ changeId, on: z.boolean() }) }, async (ctx, b) => {
    const [me, who] = [ctx.me.personId, idFrom(ctx.params.id)];
    if (who === me) throw invalid('You cannot block yourself');
    await see(me, who);
    await change(me, b.changeId, async tx => {
      if (b.on) await tx.q('insert into blocks (by_person, person_id) values ($1, $2) on conflict do nothing', [me, who]);
      else await tx.q('delete from blocks where by_person = $1 and person_id = $2', [me, who]);
      tx.touch([me], 'person', who);
      return {};
    });
    return {};
  }),

  post('/people/:id/report', { perMinute: 5, body: z.object({ changeId, reason: z.string().transform(cleanText).pipe(z.string().min(1, 'Say what happened').max(500, 'Use 500 letters or fewer')) }) }, async (ctx, b) => {
    const [me, who] = [ctx.me.personId, idFrom(ctx.params.id)];
    if (who === me) throw invalid('You cannot report yourself');
    const person = await see(me, who);
    await change(me, b.changeId, async tx => {
      await tx.q('insert into reports (id, by_person, person_id, reason) values ($1, $2, $3, $4)', [newId(), me, who, b.reason]);
      for (const o of await tx.q('select person_id from users where email_hash = any($1)', [config.ownerEmails.map(emailHash)]))
        // A report about the owner is saved, but not sent to that owner.
        if (o.person_id !== who) tx.note({ to: o.person_id, kind: 'report', data: { personId: who, name: person.name, reason: b.reason } });
      return {};
    });
    return {};
  }),

  post('/invites', { perMinute: 30, body: z.object({ changeId, personId: id.optional(), groupId: id.optional() }) }, async (ctx, b) => {
    const me = ctx.me.personId;
    const code = newCode();
    const mine = newId();
    const made = await change(me, b.changeId, async tx => {
      if (b.personId) {
        const p = (await visiblePeople(tx, me, b.personId))[0];
        if (!p) throw notFound();
        if (!p.mine) throw notAllowed(p.kind === 'user' ? 'This friend is already on Split' : 'Only the person who added this friend can invite them');
      }
      if (b.groupId) {
        const g = await tx.one(
          `select g.owner_id, m.status, exists (select 1 from group_members x where x.group_id = g.id and x.person_id = $3 and x.status in ('invited', 'active')) inside
           from groups g join group_members m on m.group_id = g.id and m.person_id = $2 where g.id = $1 and g.deleted_at is null`,
          [b.groupId, me, b.personId ?? null],
        );
        if (!g || g.status !== 'active') throw notFound();
        // An invite that brings in someone new is the same as adding a member.
        if (g.owner_id !== me && !g.inside) throw notAllowed('Only the group owner can invite new members');
      }
      await tx.q(`insert into invites (id, code_hash, from_person, person_id, group_id, expires_at) values ($1, $2, $3, $4, $5, now() + $6 * interval '1 day')`, [mine, sha256(code), me, b.personId ?? null, b.groupId ?? null, INVITE_DAYS]);
      return { id: mine };
    });
    // The first answer was lost on the way. We only keep a hash of its code, so the same invite gets a new code.
    if (made.id !== mine) await db.q('update invites set code_hash = $2 where id = $1 and used_at is null', [made.id, sha256(code)]);
    const { expires_at } = (await db.one('select expires_at from invites where id = $1', [made.id]))!;
    return { code, url: `${ctx.req.headers.get('origin')}/#/invite/${code}`, expiresAt: +expires_at };
  }),

  get('/invites/:code', { public: true, perMinute: 30 }, async ctx => {
    const i = await openInvite(db, codeFrom(ctx.params.code));
    await db.q('update invites set opened_at = now() where id = $1 and opened_at is null', [i.id]);
    const more = await db.one(
      `select (select name from groups where id = $1 and deleted_at is null) group_name, (select name from people where id = $2) person_name,
         (select count(*) from bills b where b.status = 'active' and (exists (select 1 from bill_shares s where s.bill_id = b.id and s.person_id = $2) or exists (select 1 from bill_payers y where y.bill_id = b.id and y.person_id = $2))) bill_count`,
      [i.group_id, i.person_id],
    );
    return { fromName: i.from_name, groupName: more!.group_name ?? undefined, personName: more!.person_name ?? undefined, billCount: more!.bill_count };
  }),

  post('/invites/:code/connect', { perMinute: 20, body: z.object({ changeId, accept: z.boolean() }) }, async (ctx, b) => {
    const me = ctx.me.personId;
    const codeHash = codeFrom(ctx.params.code);
    return change(me, b.changeId, async tx => {
      const i = await openInvite(tx, codeHash, true);
      const from = i.from_person as string;
      if (from === me) throw invalid('This is your own invite. Send it to your friend');
      if (await tx.one('select 1 from blocks where by_person = $1 and person_id = $2', [from, me])) throw new Fail('gone', 'This invite was cancelled');
      if (await tx.one('select 1 from blocks where by_person = $1 and person_id = $2', [me, from])) throw invalid('You blocked this person. Unblock them first');

      // The same question may also wait in Activity. Closed first, because the guest's records are about to change.
      if (i.person_id && (await tx.q("update activity set done_at = now(), read_at = coalesce(read_at, now()) where person_id = $1 and kind = 'connect-asks' and done_at is null and data->>'personId' = $2 returning id", [me, i.person_id])).length) tx.touch([me], 'activity');

      const guest = b.accept ? (i.person_id as string | null) ?? undefined : undefined;
      const group = b.accept ? (i.group_id as string | null) ?? undefined : undefined;
      const { groups } = await lockForConnect(tx, { guest, me, group });
      // The owner may have taken this person out after the invite was made. An old link must not bring them back.
      const out = group && (await tx.one("select 1 from group_members where group_id = $1 and person_id = any($2::uuid[]) and status = 'removed' and ended_at > $3", [group, guest ? [me, guest] : [me], i.created_at]));
      if (out && !guest) throw new Fail('gone', 'This group invite no longer works. Ask for a new one');
      if (guest) {
        const g = (await tx.one('select kind, created_by, merged_into, email_hash from people where id = $1', [guest]))!;
        if (g.kind !== 'guest' || g.created_by !== from || g.merged_into) throw new Fail('gone', 'This invite has already been used');
        const mine = (await tx.one('select email_hash from users where person_id = $1', [me]))!;
        if (g.email_hash && g.email_hash !== mine.email_hash) throw notAllowed('This invite is for a different email. Sign in with the email your friend used');
        await takeOver(tx, guest, me, groups);
      }
      if (group && !out) {
        // The sender may have left the group since, and then their invite no longer opens it.
        const g = await tx.one(
          `select g.name, g.owner_id, g.archived_at from groups g join group_members m on m.group_id = g.id where g.id = $1 and g.deleted_at is null and m.person_id = $2 and m.status = 'active'`,
          [group, from],
        );
        if (!g) throw new Fail('gone', 'This group invite no longer works. Ask for a new one');
        const members = (await tx.q("select person_id id, status from group_members where group_id = $1 and status in ('invited', 'active')", [group])).map(m => ({ id: m.id as string, in: m.status === 'active' }));
        const already = members.find(m => m.id === me);
        if (!already && g.archived_at) throw invalid('This group is archived, so nobody can join it now');
        if (!already && members.length >= MAX_PEOPLE) throw invalid('This group is full');
        if (!already?.in) {
          await tx.q(
            `insert into group_members (group_id, person_id, status, added_by, joined_at) values ($1, $2, 'active', $3, now())
             on conflict (group_id, person_id) do update set status = 'active', joined_at = now(), ended_at = null`,
            [group, me, from],
          );
          await tx.q('update groups set version = version + 1 where id = $1', [group]);
          if (g.owner_id !== from) tx.note({ to: g.owner_id, kind: 'group-joined', groupId: group, data: { title: g.name } });
        }
        tx.touch([me, ...members.map(m => m.id)], 'group', group);
        await tx.settle({ person: me, groupId: group, kinds: ['group-invite'] });
      }
      await tx.q('insert into contacts (owner_id, person_id) values ($1, $2), ($2, $1) on conflict do nothing', [me, from]);
      await tx.q('update invites set used_by = $2, used_at = now() where id = $1', [i.id, me]);
      tx.touch([me], 'person', from);
      tx.touch([from], 'person', me);
      tx.note({ to: from, kind: 'friend-joined', groupId: out ? undefined : group, data: { connected: guest ? 1 : 0 } });
      return {};
    });
  }),
];
