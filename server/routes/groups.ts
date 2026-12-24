import { z } from 'zod';
import type { Group } from '../../shared/api';
import { billTransfers, isDisputed } from '../../shared/money/ledger';
import { MAX_PEOPLE, longText, pid } from '../billInput';
import { assertCanAdd } from '../canAdd';
import { change, type Tx } from '../change';
import type { Db } from '../db';
import { Fail, invalid, notAllowed, notFound } from '../errors';
import { changeId } from '../ids';
import { groupPeople, groupRole, idFrom, readBills, readGroups, withAccounts, type Role } from '../read';
import { patch, post, type Route } from '../router';
import { cleanName } from '../text';

const fields = {
  name: z.string().transform(cleanName).pipe(z.string().min(1, 'Name the group').max(60, 'Use 60 letters or fewer')),
  type: z.enum(['travel', 'home', 'party', 'work', 'other']),
  about: longText(200, 'Use 200 letters or fewer').optional(),
};
const only = { body: z.object({ changeId }) };

interface Open { id: string; me: string; role: Role; group: Group; here: string[] }

/** Locks the group, then reads it. Every change to a group starts here, so none can overlap a bill being saved in it. */
async function open(tx: Tx, id: string, need: { owner?: boolean; deleted?: boolean } = { owner: true }, people: string[] = []): Promise<Open> {
  await tx.lock({ groups: [id], people });
  const me = tx.by;
  const role = await groupRole(tx, me, id);
  if (!role) throw notFound();
  if (need.owner && role !== 'owner') throw notAllowed('Only the group owner can do this');
  const [group] = await readGroups(tx, [id], me);
  if (group.deleted && !need.deleted) throw invalid('This group was deleted. Restore it first');
  return { id, me, role, group, here: await groupPeople(tx, id) };
}

/** Tells everyone's open app, adds a line to Activity, and returns the group as it is now. */
async function done(tx: Tx, g: Open, what: string | null, also: string[] = []): Promise<{ group: Group }> {
  const [group] = await readGroups(tx, [g.id], g.me);
  const can = await withAccounts(tx, [...new Set([...g.here, ...(await groupPeople(tx, g.id)), ...also])]);
  tx.touch(can, 'group', g.id);
  if (what) for (const to of g.here) if (can.has(to)) tx.note({ to, kind: 'group-changed', groupId: g.id, data: { title: group.name, what } });
  return { group };
}

async function invite(tx: Tx, groupId: string, title: string, people: string[]) {
  const can = await withAccounts(tx, people);
  for (const to of can) tx.note({ to, kind: 'group-invite', needsAction: true, groupId, data: { title } });
}

/** Open disputes in this group. The money they set aside is missing from the balances, but may come back. */
async function setAside(db: Db, groupId: string) {
  const rows = await db.q("select distinct b.id from bills b join disputes d on d.bill_id = b.id where b.group_id = $1 and b.status = 'active' and d.kind = 'dispute' and d.state = 'open'", [groupId]);
  const bills = await readBills(db, rows.map(r => r.id));
  return bills.flatMap(b => {
    const disputedBy = b.disputes.filter(d => d.kind === 'dispute' && d.state === 'open').map(d => d.by);
    return [...disputedBy, ...billTransfers({ ...b, disputedBy }).filter(t => isDisputed({ disputedBy }, t)).flatMap(t => [t.from, t.to])];
  });
}

/** No debt is left behind: refuses until everything between this person and the group is settled. */
async function assertSettled(tx: Tx, { id, group, me }: Open, person: string) {
  const [has, are] = person === me ? ['You have', 'You are'] : ['They have', 'They are'];
  if (group.owes.some(t => t.from === person || t.to === person)) throw invalid(`${has} a balance in this group. Settle it first`);
  const waiting = await tx.one(
    "select 1 from payments p join payment_parts t on t.payment_id = p.id where t.group_id = $1 and p.status = 'pending' and (p.from_person = $2 or p.to_person = $2)",
    [id, person],
  );
  if (waiting) throw invalid(`${has} a payment in this group that is not confirmed yet`);
  if ((await setAside(tx, id)).includes(person)) throw invalid(`${are} on a bill with an open dispute. Sort it out first`);
}

/** Works for new people, and for people who left or were removed before. */
async function add(tx: Tx, groupId: string, people: string[]) {
  await tx.q(
    `insert into group_members (group_id, person_id, status, added_by, added_at) select $1, p, 'invited', $3, clock_timestamp() from unnest($2::uuid[]) p
     on conflict (group_id, person_id) do update set status = 'invited', added_by = excluded.added_by, added_at = excluded.added_at, joined_at = null, ended_at = null`,
    [groupId, people, tx.by],
  );
}
const end = async (tx: Tx, g: Open, person: string, status: 'left' | 'removed') => {
  await tx.q('update group_members set status = $3, ended_at = clock_timestamp() where group_id = $1 and person_id = $2', [g.id, person, status]);
  await tx.settle({ person, groupId: g.id, kinds: ['group-invite'] });
};
const set = (tx: Tx, g: Open, column: 'archived_at' | 'deleted_at', on: boolean) => tx.q(`update groups set ${column} = ${on ? 'now()' : 'null'}, version = version + 1 where id = $1`, [g.id]);

export const routes: Route[] = [
  post('/groups', { body: z.object({ changeId, id: pid, ...fields, memberIds: z.array(pid).max(MAX_PEOPLE, `Up to ${MAX_PEOPLE} people fit in a group`) }) }, (ctx, o) =>
    change(ctx.me.personId, o.changeId, async tx => {
      const me = tx.by;
      const others = [...new Set(o.memberIds)].filter(p => p !== me);
      if (!others.length) throw invalid('Add at least one other person', 'memberIds');
      if (others.length >= MAX_PEOPLE) throw invalid(`Up to ${MAX_PEOPLE} people fit in a group`, 'memberIds');
      // A guest may be connecting to their new account right now. Wait for that, so the group never keeps the old record.
      await tx.lock({ groups: [o.id], people: others });
      await assertCanAdd(tx, me, others, 'memberIds');
      const made = await tx.one('insert into groups (id, name, type, about, owner_id, created_by) values ($1, $2, $3, $4, $5, $5) on conflict (id) do nothing returning id', [o.id, o.name, o.type, o.about || null, me]);
      if (!made) throw new Fail('conflict', 'This group was already saved');
      await tx.q("insert into group_members (group_id, person_id, status, added_by, joined_at) values ($1, $2, 'active', $2, now())", [o.id, me]);
      await add(tx, o.id, others);
      await invite(tx, o.id, o.name, others);
      const [group] = await readGroups(tx, [o.id], me);
      tx.touch(await withAccounts(tx, [me, ...others]), 'group', o.id);
      return { group };
    })),

  patch('/groups/:id', { body: z.object({ changeId, version: z.int(), name: fields.name.optional(), type: fields.type.optional(), about: fields.about }) }, (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const g = await open(tx, id);
      if (o.version !== g.group.version) throw new Fail('conflict', 'This group was changed on another device first', { latest: g.group });
      await tx.q(
        'update groups set name = coalesce($2, name), type = coalesce($3, type), about = case when $4::text is null then about else nullif($4, \'\') end, version = version + 1 where id = $1',
        [id, o.name ?? null, o.type ?? null, o.about ?? null],
      );
      return done(tx, g, 'edited');
    });
  }),

  post('/groups/:id/members', { body: z.object({ changeId, add: z.array(pid).max(MAX_PEOPLE).optional(), remove: pid.optional() }) }, (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const g = await open(tx, id, { owner: true }, o.add);
      const fresh = [...new Set(o.add ?? [])].filter(p => !g.here.includes(p));
      if (fresh.length) {
        if (g.group.archived) throw invalid('This group is archived. Bring it back to add people');
        if (g.here.length + fresh.length > MAX_PEOPLE) throw invalid(`Up to ${MAX_PEOPLE} people fit in a group`, 'add');
        await assertCanAdd(tx, g.me, fresh, 'add');
        await add(tx, id, fresh);
        await invite(tx, id, g.group.name, fresh);
      }
      if (o.remove) {
        if (o.remove === g.me) throw invalid('Make someone else the owner, then leave the group', 'remove');
        if (!g.here.includes(o.remove)) throw invalid('This person is not in the group', 'remove');
        await assertSettled(tx, g, o.remove);
        await end(tx, g, o.remove, 'removed');
        if ((await withAccounts(tx, [o.remove])).size) tx.note({ to: o.remove, kind: 'group-changed', groupId: id, data: { title: g.group.name, what: 'removed' } });
      }
      return done(tx, g, null);
    });
  }),

  post('/groups/:id/join', only, (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const g = await open(tx, id, {});
      if (g.role !== 'invited') return { group: g.group };
      await tx.q("update group_members set status = 'active', joined_at = now() where group_id = $1 and person_id = $2", [id, g.me]);
      await tx.settle({ person: g.me, groupId: id, kinds: ['group-invite'] });
      tx.note({ to: g.group.ownerId, kind: 'group-joined', groupId: id, data: { title: g.group.name } });
      return done(tx, g, null);
    });
  }),

  // Someone who was only invited can use this to say no.
  post('/groups/:id/leave', only, (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const g = await open(tx, id, {});
      if (g.role === 'owner') throw invalid('Make someone else the owner, then leave the group');
      await assertSettled(tx, g, g.me);
      await end(tx, g, g.me, 'left');
      tx.note({ to: g.group.ownerId, kind: 'group-left', groupId: id, data: { title: g.group.name } });
      await done(tx, g, null);
      return {};
    });
  }),

  post('/groups/:id/owner', { body: z.object({ changeId, personId: pid }) }, (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const g = await open(tx, id);
      if (o.personId === g.me) return { group: g.group };
      const active = g.group.members.some(m => m.id === o.personId && m.status === 'active');
      if (!active || !(await withAccounts(tx, [o.personId])).size) throw invalid('Choose someone who has joined the group from their own phone', 'personId');
      await tx.q('update groups set owner_id = $2, version = version + 1 where id = $1', [id, o.personId]);
      return done(tx, g, 'owner');
    });
  }),

  post('/groups/:id/archive', only, (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const g = await open(tx, id);
      if (g.group.archived) return { group: g.group };
      await set(tx, g, 'archived_at', true);
      return done(tx, g, 'archived');
    });
  }),
  post('/groups/:id/unarchive', only, (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const g = await open(tx, id);
      if (!g.group.archived) return { group: g.group };
      await set(tx, g, 'archived_at', false);
      return done(tx, g, 'unarchived');
    });
  }),

  post('/groups/:id/delete', only, (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const g = await open(tx, id, { owner: true, deleted: true });
      if (g.group.deleted) return { group: g.group };
      if (g.group.owes.length) throw invalid('Some people still owe money in this group. Settle every balance first');
      if (await tx.one("select 1 from payments p join payment_parts t on t.payment_id = p.id where t.group_id = $1 and p.status = 'pending'", [id])) throw invalid('A payment in this group is not confirmed yet');
      if ((await setAside(tx, id)).length) throw invalid('A bill in this group has an open dispute. Sort it out first');
      await set(tx, g, 'deleted_at', true);
      await tx.settle({ groupId: id, kinds: ['group-invite'] });
      return done(tx, g, 'deleted');
    });
  }),
  post('/groups/:id/restore', only, (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const g = await open(tx, id, { owner: true, deleted: true });
      if (!g.group.deleted) return { group: g.group };
      await set(tx, g, 'deleted_at', false);
      await invite(tx, id, g.group.name, g.group.members.filter(m => m.status === 'invited').map(m => m.id));
      return done(tx, g, 'restored');
    });
  }),
];
