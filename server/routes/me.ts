import { z } from 'zod';
import type { Settings } from '../../shared/api';
import { DIRECT } from '../../shared/money/types';
import { tryAgain } from '../again';
import { change } from '../change';
import { config } from '../config';
import { csvAmount, toCsv } from '../csv';
import { db } from '../db';
import { notAllowed } from '../errors';
import { changeId } from '../ids';
import { del, get, patch, type Route } from '../router';
import { fullSettings, loadMe, sessionCookie } from '../session';
import { personName } from '../text';
import { whoSees } from '../visible';

/** The first bytes must match the type. An SVG can hold a script, so only real photos are allowed. */
function isPhoto(s: string) {
  const m = s.match(/^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!m) return false;
  const b = Buffer.from(m[2], 'base64');
  if (m[1] === 'jpeg') return b.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (m[1] === 'png') return b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  return b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
}

const minute = z.int().min(0).max(1439);
const on = z.boolean().optional();
const edit = z.object({
  changeId,
  name: personName.optional(),
  /** null or empty takes it away. */
  photo: z.string().max(39999, 'That photo is too large').refine(s => !s || isPhoto(s), 'Use a JPG, PNG or WebP photo').nullable().optional(),
  color: z.int().min(0).max(3).optional(),
  upi: z.string().trim().refine(s => !s || /^[a-z0-9._-]{2,100}@[a-z][a-z0-9]{1,63}$/i.test(s), 'A UPI ID looks like name@bank').nullable().optional(),
  setupDone: on, findable: on, linksShowUpi: on,
  settings: z.strictObject({
    theme: z.enum(['auto', 'light', 'dark']).optional(),
    push: z.strictObject({ bills: on, edits: on, payments: on, disputes: on, groups: on }).optional(),
    quiet: z.strictObject({ from: minute, to: minute }).refine(q => q.from !== q.to, 'Choose two different times').nullable().optional(),
  }).optional(),
});

export const routes: Route[] = [
  patch('/me', { perMinute: 60, body: edit }, async (ctx, b) => {
    const me = ctx.me.personId;
    // The answer holds an email, so it is read fresh and never stored with the change.
    await change(me, b.changeId, async tx => {
      const u = (await tx.one('select * from users where person_id = $1 for update', [me]))!;
      const old: Settings = fullSettings(u.settings);
      const settings = { ...old, ...b.settings, push: { ...old.push, ...b.settings?.push } };
      await tx.q(
        `update people set name = coalesce($2, name), color = coalesce($3, color), photo = case when $4 then $5 else photo end where id = $1`,
        [me, b.name ?? null, b.color ?? null, b.photo !== undefined, b.photo || null],
      );
      await tx.q(
        `update users set upi = case when $2 then $3 else upi end, setup_done = coalesce($4, setup_done), findable = coalesce($5, findable),
           links_show_upi = coalesce($6, links_show_upi), settings = $7 where person_id = $1`,
        [me, b.upi !== undefined, b.upi || null, b.setupDone ?? null, b.findable ?? null, b.linksShowUpi ?? null, settings],
      );
      if (b.findable === false) await tx.q('delete from directory where person_id = $1', [me]);
      if (b.findable) await tx.q('insert into directory (email_hash, person_id) values ($1, $2) on conflict do nothing', [u.email_hash, me]);
      tx.touch([me], 'me');
      if (b.name !== undefined || b.photo !== undefined || b.color !== undefined || b.upi !== undefined) tx.touch(await whoSees(tx, me), 'person', me);
      return {};
    });
    return { me: await loadMe(db, me) };
  }),

  del('/me', { perMinute: 10, body: z.object({ changeId, confirm: z.literal('DELETE', 'Type DELETE to confirm') }) }, async (ctx, b) => {
    const me = ctx.me.personId;
    if (ctx.me.owner && config.ownerEmails.length < 2) throw notAllowed('You are the only owner of Split, so your account cannot be deleted. Add another owner email first');
    await change(me, b.changeId, async tx => {
      const mine = () => tx.q('select group_id, status from group_members where person_id = $1', [me]);
      const locked = (await mine()).map(g => g.group_id as string);
      await tx.lock({ groups: locked });
      const u = (await tx.one('select id, email_hash from users where person_id = $1 for update', [me]))!;
      const groups = await mine();
      if (groups.some(g => !locked.includes(g.group_id))) throw tryAgain();
      const near = await whoSees(tx, me);

      // Groups they own pass to the member who has been there longest. With nobody left to take over, nothing changes.
      const moved = await tx.q(
        `update groups g set version = version + 1, owner_id = n.person_id from (
           select distinct on (m.group_id) m.group_id, m.person_id from group_members m join users u on u.person_id = m.person_id
           where m.group_id = any($2) and m.status = 'active' and m.person_id <> $1 order by m.group_id, coalesce(m.joined_at, m.added_at), m.person_id
         ) n where n.group_id = g.id and g.owner_id = $1 returning g.id, g.name, g.owner_id`,
        [me, locked],
      );
      for (const g of moved) tx.note({ to: g.owner_id, kind: 'group-changed', groupId: g.id, data: { title: g.name, what: 'owner' } });
      // Someone with money still open in a group stays a member, so the others can settle it.
      await tx.q(
        `update group_members m set status = 'left', ended_at = now() where person_id = $1 and status in ('invited', 'active')
           and not exists (select 1 from groups g where g.id = m.group_id and g.owner_id = $1)
           and not exists (select 1 from balances b where b.scope = m.group_id::text and (b.a = $1 or b.b = $1))
           and not exists (select 1 from payment_parts t join payments p on p.id = t.payment_id where t.group_id = m.group_id and p.status = 'pending' and $1 in (p.from_person, p.to_person))
           and not exists (select 1 from disputes d join bills b on b.id = d.bill_id join bill_shares s on s.bill_id = b.id where b.group_id = m.group_id and b.status = 'active' and d.state = 'open' and s.person_id = $1)`,
        [me],
      );
      for (const m of await tx.q("select group_id, array_agg(person_id) people from group_members where group_id = any($1) and person_id <> $2 group by group_id", [locked, me])) tx.touch(m.people, 'group', m.group_id);

      await tx.q("update people set name = 'Deleted user', kind = 'deleted', photo = null, color = 0, email_hash = null where id = $1 or merged_into = $1", [me]);
      // Guest records other people made with this email, and unused invites for them.
      const guests = (await tx.q('update people set email_hash = null where email_hash = $1 returning id', [u.email_hash])).map(p => p.id);
      await tx.q('update invites set cancelled_at = now() where cancelled_at is null and used_at is null and (from_person = $1 or person_id = any($2))', [me, guests]);
      await tx.q('update links set cancelled_at = now() where cancelled_at is null and (created_by = $1 or person_id = $1)', [me]);
      await tx.q('delete from allowed_emails where email_hash = $1', [u.email_hash]);
      await tx.q("delete from activity where person_id = $1 or (kind = 'access-asks' and data->>'emailHash' = $2)", [me, u.email_hash]);
      await tx.q(`update activity set data = data || '{"name": "Deleted user"}' where data->>'personId' = $1`, [me]);
      await tx.q('delete from contacts where owner_id = $1 or person_id = $1', [me]);
      await tx.q('delete from blocks where by_person = $1 or person_id = $1', [me]);
      await tx.q('delete from mutes where person_id = $1 or target_id = $1', [me]);
      await tx.q('delete from feed_items where person_id = $1', [me]);
      await tx.q("update changes set response = '{}' where person_id = $1", [me]);
      // Sessions, alert tokens and the directory entry go too.
      await tx.q('delete from directory where person_id = $1', [me]);
      await tx.q('delete from users where id = $1', [u.id]);
      tx.touch(near, 'person', me);
      return {};
    });
    ctx.setHeader('set-cookie', sessionCookie(ctx.req, ''));
    return {};
  }),

  get('/export.csv', { perMinute: 10 }, async ctx => {
    const me = ctx.me.personId;
    const [bills, payments] = await Promise.all([
      db.q(
        `select b.date, b.title, b.category, b.note, b.total, b.status, g.name group_name,
           (select string_agg(p.name, ', ' order by y.position) from bill_payers y join people p on p.id = y.person_id where y.bill_id = b.id) paid_by,
           coalesce((select amount from bill_payers where bill_id = b.id and person_id = $1), 0) paid,
           coalesce((select amount from bill_shares where bill_id = b.id and person_id = $1), 0) share
         from bills b left join groups g on g.id = b.group_id
         where b.id in (select bill_id from bill_shares where person_id = $1 union select bill_id from bill_payers where person_id = $1)
         order by b.date desc, b.created_at desc`,
        [me],
      ),
      db.q(
        `select p.date, p.amount, p.method, p.note, p.status, p.from_person, f.name from_name, t.name to_name,
           (select string_agg(coalesce(g.name, 'Direct'), ', ' order by g.name) from payment_parts x left join groups g on g.id = x.group_id where x.payment_id = p.id) places
         from payments p join people f on f.id = p.from_person join people t on t.id = p.to_person
         where p.from_person = $1 or p.to_person = $1 order by p.date desc, p.created_at desc`,
        [me],
      ),
    ]);
    const word = (s: string) => s[0].toUpperCase() + s.slice(1);
    const csv = toCsv([
      ['Type', 'Date', 'Title', 'Category', 'Group', 'Total (INR)', 'Paid by', 'You paid (INR)', 'Your share (INR)', 'Status', 'Note'],
      ...bills.map(b => ['Bill', b.date, b.title, b.category, b.group_name ?? word(DIRECT), csvAmount(b.total), b.paid_by, csvAmount(b.paid), csvAmount(b.share), word(b.status), b.note]),
      ...payments.map(p => ['Payment', p.date, `${p.from_name} paid ${p.to_name}`, p.method === 'upi' ? 'UPI' : 'Cash', p.places, csvAmount(p.amount), p.from_name, csvAmount(p.from_person === me ? p.amount : 0), '', word(p.status), p.note]),
    ]);
    return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="split.csv"' } });
  }),
];
