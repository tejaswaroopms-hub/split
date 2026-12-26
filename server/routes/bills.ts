import { z } from 'zod';
import type { Bill, BillDetail, BillInput, Page } from '../../shared/api';
import { ASKS, addHistory, assertLive, latest, loadBill, lockBill, viewers, type Loaded } from '../billCore';
import { billInput, checkBill, longText, pid, reason } from '../billInput';
import { commentOnBill, replyToBill, resolveDispute } from '../billReplies';
import { assertNotBlocked } from '../blocks';
import { assertCanAdd } from '../canAdd';
import { change, type Tx } from '../change';
import { db, type Row } from '../db';
import { Fail, invalid, notAllowed, notFound } from '../errors';
import { changeId, isId } from '../ids';
import { forEyes, BILLS_I_SEE, groupPeople, idFrom, peopleOn, readBills, toBillLink, withAccounts } from '../read';
import { del, get, post, put, type Route } from '../router';

const PAGE = 30;
const words = longText(1000, 'Use 1,000 letters or fewer');

/** Everyone new on the bill must be allowed there: members for a group bill, people the caller knows for a direct one. */
async function assertMayJoin(tx: Tx, me: string, groupId: string | null, people: string[], here: string[]) {
  if (!groupId) return assertCanAdd(tx, me, people, 'participants');
  if (people.some(p => !here.includes(p))) throw invalid('Everyone on this bill must be in the group. Add them to the group first', 'participants');
  await assertNotBlocked(tx, me, people.filter(p => p !== me));
}

/** Writes who paid and who shares. People already on the bill keep when they last answered. */
async function saveParts(tx: Tx, billId: string, b: BillInput, replies: Bill['replies'], version: number) {
  await tx.q('delete from bill_payers where bill_id = $1', [billId]);
  await tx.q(
    'insert into bill_payers (bill_id, person_id, amount, position) select $1, p, a, n from unnest($2::uuid[], $3::bigint[]) with ordinality x (p, a, n)',
    [billId, b.payers.map(p => p.id), b.payers.map(p => p.amount)],
  );
  await tx.q('delete from bill_shares where bill_id = $1 and not (person_id = any($2::uuid[]))', [billId, b.participants]);
  await tx.q(
    `insert into bill_shares (bill_id, person_id, amount, position, reply, reply_version, replied_at)
     select $1, p, a, n, r, case when p = $5 then $6::int end, case when p = $5 then now() end
     from unnest($2::uuid[], $3::bigint[], $4::text[]) with ordinality x (p, a, r, n)
     on conflict (bill_id, person_id) do update set amount = excluded.amount, position = excluded.position, reply = excluded.reply,
       reply_version = coalesce(excluded.reply_version, bill_shares.reply_version), replied_at = coalesce(excluded.replied_at, bill_shares.replied_at)`,
    [billId, b.participants, b.participants.map(p => b.shares[p]), b.participants.map(p => replies[p]), tx.by, version],
  );
}

/** A receipt can be used once, by the person who added it. */
async function useReceipt(tx: Tx, billId: string, next: string | undefined, now?: string) {
  if (next === now) return;
  if (now) await tx.q('update receipts set removed_at = now() where id = $1', [now]);
  if (!next) return;
  const ok = await tx.one(
    'update receipts set bill_id = $2 where id = $1 and uploaded_by = $3 and bill_id is null and payment_id is null and removed_at is null returning id',
    [next, billId, tx.by],
  );
  if (!ok) throw invalid('This receipt image was not found. Add it again', 'receiptId');
}

async function create(tx: Tx, id: string, b: BillInput): Promise<Bill> {
  const me = tx.by;
  const everyone = peopleOn(b);
  await tx.lock(b.groupId ? { groups: [b.groupId] } : { people: everyone });
  let here: string[] = [];
  if (b.groupId) {
    here = await groupPeople(tx, b.groupId);
    if (!here.includes(me)) throw notFound();
    const g = (await tx.one('select archived_at, deleted_at from groups where id = $1', [b.groupId]))!;
    if (g.deleted_at) throw invalid('This group was deleted', 'groupId');
    if (g.archived_at) throw invalid('This group is archived. Bring it back to add bills', 'groupId');
  } else if (!everyone.includes(me)) throw invalid('You must pay for or share a bill that is not in a group', 'participants');
  await assertMayJoin(tx, me, b.groupId, everyone, here);

  const made = await tx.one(
    `insert into bills (id, group_id, title, total, date, category, note, method, input, created_by, upi_ref, payee)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict (id) do nothing returning id`,
    [id, b.groupId, b.title, b.total, b.date, b.category, b.note ?? null, b.method, JSON.stringify(b.input), me, b.upiRef ?? null, b.payee ?? null],
  );
  if (!made) throw new Fail('conflict', 'This bill was already saved');
  await saveParts(tx, id, b, Object.fromEntries(b.participants.map(p => [p, p === me ? 'accepted' : 'waiting'])), 1);
  await useReceipt(tx, id, b.receiptId);
  await addHistory(tx, { id, version: 1 }, 'created', { after: { title: b.title, total: b.total, payers: b.payers, participants: b.participants, shares: b.shares } });

  const can = await withAccounts(tx, [...new Set([...everyone, ...here])]);
  for (const to of everyone) if (can.has(to)) tx.note({ to, kind: 'bill-added', needsAction: true, billId: id, groupId: b.groupId ?? undefined, data: { title: b.title, total: b.total, share: b.shares[to] ?? 0 } });
  // The rest of the group can read about it too, but their phones stay silent: it does not change what they owe.
  for (const to of here) if (can.has(to) && !everyone.includes(to)) tx.note({ to, kind: 'bill-added', quiet: true, billId: id, groupId: b.groupId ?? undefined, data: { title: b.title, total: b.total, watching: 1 } });
  tx.touch(can, 'bill', id);
  return forEyes(await latest(tx, id), tx.by);
}

const FIELDS = ['title', 'total', 'date', 'category', 'note', 'payers', 'participants', 'method', 'input', 'shares', 'receiptId', 'upiRef', 'payee'] as const;
/** Changes to these are worth telling everyone, even when their own amount stays the same. */
const SHOWN = ['title', 'total', 'date', 'category', 'note'] as const;
/** The database may return the same object with its keys in another order. */
const text = (v: unknown): string =>
  JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? '';

function assertKeeper({ keepers }: Loaded, me: string) {
  if (!keepers.includes(me)) throw notAllowed('Only the person who added this bill or the group owner can change it');
}

async function edit(tx: Tx, id: string, version: number, why: string, b: BillInput): Promise<Bill> {
  const me = tx.by;
  const at = await lockBill(tx, me, id, peopleOn(b));
  const { bill: old, group } = at;
  assertKeeper(at, me);
  assertLive(at);
  if (version !== old.version) throw new Fail('conflict', 'Someone else changed this bill first', { latest: forEyes(old, me) });
  if (b.groupId !== old.groupId) throw invalid('A bill cannot be moved to another group. Delete it and add it there', 'groupId');

  const was = peopleOn(old);
  const now = peopleOn(b);
  if (!group && !now.includes(me)) throw invalid('You must pay for or share a bill that is not in a group', 'participants');
  // People already on the bill may stay on it, even if they have left the group since.
  await assertMayJoin(tx, me, b.groupId, now.filter(p => !was.includes(p)), group?.here ?? []);

  // A group owner who is not on the bill cannot see its UPI reference, so it is kept as it was.
  if (!was.includes(me)) b = { ...b, upiRef: b.upiRef ?? old.upiRef };
  const changed = FIELDS.filter(f => text(old[f]) !== text(b[f]));
  if (!changed.length) throw invalid('Nothing has changed yet');
  const next = version + 1;

  const paid = (x: Pick<Bill, 'payers'>, p: string) => x.payers.find(y => y.id === p)?.amount ?? 0;
  const moved = new Set(now.filter(p => !was.includes(p) || old.shares[p] !== b.shares[p] || paid(old, p) !== paid(b, p)));
  const replies: Bill['replies'] = Object.fromEntries(b.participants.map(p => {
    const before = old.replies[p] ?? 'waiting';
    return [p, p === me ? 'accepted' : moved.has(p) && before === 'accepted' ? 'review' : before];
  }));

  await tx.q(
    `update bills set title = $2, total = $3, date = $4, category = $5, note = $6, method = $7, input = $8, upi_ref = $9, payee = $10, version = $11, updated_at = now() where id = $1`,
    [id, b.title, b.total, b.date, b.category, b.note ?? null, b.method, JSON.stringify(b.input), b.upiRef ?? null, b.payee ?? null, next],
  );
  await saveParts(tx, id, b, replies, next);
  await useReceipt(tx, id, b.receiptId, old.receiptId);
  const pick = (x: Partial<Bill>) => Object.fromEntries(changed.map(f => [f, x[f]])) as Partial<Bill>;
  await addHistory(tx, { id, version: next }, 'edited', { reason: why, before: pick(old), after: pick(b) });

  // Whoever is no longer on the bill has nothing left to dispute. Fixing the bill yourself also answers your own.
  const gone = was.filter(p => !now.includes(p));
  const raised = old.disputes.filter(d => d.state === 'open');
  const over = raised.filter(d => gone.includes(d.by) || d.by === me);
  await tx.q("update disputes set state = 'resolved', resolved_at = clock_timestamp(), resolved_by = $2 where id = any($1)", [over.map(d => d.id), me]);
  await tx.q(
    `update activity set done_at = now(), read_at = coalesce(read_at, now()) where bill_id = $1 and needs_action and done_at is null
       and ((kind in ('dispute', 'question') and by_person = any($2::uuid[])) or (person_id = any($3::uuid[])))`,
    [id, over.map(d => d.by), gone],
  );
  await tx.settle({ person: me, billId: id, kinds: ASKS });

  const can = await viewers(tx, { ...at, bill: { ...old, participants: b.participants, payers: b.payers } }, gone);
  const shown = SHOWN.some(f => changed.includes(f));
  for (const to of new Set([...now, ...gone])) {
    if (!can.has(to) || to === me) continue;
    const data = { title: b.title, total: b.total, share: b.shares[to] ?? 0, before: old.shares[to] ?? 0, reason: why };
    const note = { to, billId: id, groupId: b.groupId ?? undefined };
    if (gone.includes(to)) tx.note({ ...note, kind: 'bill-edited', data: { ...data, removed: 1 } });
    else if (!was.includes(to)) tx.note({ ...note, kind: 'bill-added', needsAction: true, data });
    else if (moved.has(to) || raised.some(d => d.by === to && d.kind === 'dispute')) {
      // One request per bill is enough: the newest amount replaces the older question.
      await tx.settle({ person: to, billId: id, kinds: ASKS });
      tx.note({ ...note, kind: 'bill-edited', needsAction: true, data });
    } else if (shown) tx.note({ ...note, kind: 'bill-edited', data });
  }
  tx.touch(can, 'bill', id);
  return forEyes(await latest(tx, id), tx.by);
}

/** Payments are never touched. Without the bill, the balance simply turns the other way. */
async function remove(tx: Tx, id: string, why?: string): Promise<Bill> {
  const at = await lockBill(tx, tx.by, id);
  assertKeeper(at, tx.by);
  if (at.bill.status === 'deleted') return at.bill;
  assertLive(at);
  await tx.q("update bills set status = 'deleted', deleted_at = now(), updated_at = now(), version = version + 1 where id = $1", [id]);
  // done_at is exactly deleted_at, so restoring can bring back just these.
  await tx.q('update activity set done_at = now() where bill_id = $1 and needs_action and done_at is null', [id]);
  await announce(tx, at, 'deleted', why);
  return forEyes(await latest(tx, id), tx.by);
}

async function restore(tx: Tx, id: string): Promise<Bill> {
  const at = await lockBill(tx, tx.by, id);
  assertKeeper(at, tx.by);
  if (at.bill.status === 'active') return at.bill;
  if (at.group?.deleted) throw invalid('This group was deleted. Restore it first');
  await tx.q('update activity a set done_at = null from bills b where b.id = $1 and a.bill_id = b.id and a.needs_action and a.done_at = b.deleted_at', [id]);
  await tx.q("update bills set status = 'active', deleted_at = null, updated_at = now(), version = version + 1 where id = $1", [id]);
  await announce(tx, at, 'restored');
  return forEyes(await latest(tx, id), tx.by);
}

async function announce(tx: Tx, at: Loaded, what: 'deleted' | 'restored', why?: string) {
  const { bill } = at;
  await addHistory(tx, { id: bill.id, version: bill.version + 1 }, what, { reason: why });
  const can = await viewers(tx, at);
  for (const to of peopleOn(bill)) {
    if (can.has(to)) tx.note({ to, kind: `bill-${what}`, billId: bill.id, groupId: bill.groupId ?? undefined, data: { title: bill.title, total: bill.total, share: bill.shares[to] ?? 0, reason: why || null } });
  }
  tx.touch(can, 'bill', bill.id);
  tx.touch(can, 'activity');
}

const cursor = z.tuple([z.iso.date(), z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?[+-]\d\d(:?\d\d)?$/), z.uuid()]);
function readCursor(s: string | null) {
  if (!s) return [null, null, null];
  try { return cursor.parse(JSON.parse(Buffer.from(s, 'base64url').toString())); } catch { throw invalid('Start the list again from the top', 'before'); }
}

async function list(me: string, q: URLSearchParams): Promise<Page<Bill>> {
  const [scope, person, month] = [q.get('scope'), q.get('person'), q.get('month')];
  if (person && !isId(person)) throw notFound();
  if (month && !/^[12]\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw invalid('Choose a month', 'month');
  if (scope && scope !== 'direct') {
    // Someone who left still has the bills they are on. A stranger learns nothing, not even that the group exists.
    if (!(await db.one('select 1 from group_members where group_id = $1 and person_id = $2', [idFrom(scope), me]))) throw notFound();
  }
  const [day, at, id] = readCursor(q.get('before'));
  const rows = await db.q(
    `select b.id, b.date, b.created_at::text at from bills b
     where b.id in ${BILLS_I_SEE}
       and ($2::text is null or b.group_id is not distinct from nullif($2, 'direct')::uuid)
       and ($3::uuid is null or (
         exists (select 1 from bill_shares where bill_id = b.id and person_id = $3 union all select 1 from bill_payers where bill_id = b.id and person_id = $3)
         and exists (select 1 from bill_shares where bill_id = b.id and person_id = $1 union all select 1 from bill_payers where bill_id = b.id and person_id = $1)))
       and ($4::text is null or (b.date >= ($4 || '-01')::date and b.date < (($4 || '-01')::date + interval '1 month')))
       and ($5::text is null or b.category = $5)
       and ($6::text is null or (b.date, b.created_at, b.id) < ($6::date, $7::timestamptz, $8::uuid))
     order by b.date desc, b.created_at desc, b.id desc limit ${PAGE + 1}`,
    [me, scope, person, month, q.get('category'), day, at, id],
  );
  const page = rows.slice(0, PAGE);
  const last = page[PAGE - 1];
  return {
    items: (await readBills(db, page.map(r => r.id))).map(b => forEyes(b, me)),
    next: rows.length > PAGE ? Buffer.from(JSON.stringify([last.date, last.at, last.id])).toString('base64url') : undefined,
  };
}

async function detail(me: string, id: string): Promise<BillDetail> {
  const at = await loadBill(db, me, id);
  const { bill, group } = at;
  const [history, comments, links] = await Promise.all([
    db.q('select * from bill_history where bill_id = $1 order by at, id', [id]),
    db.q('select * from bill_comments where bill_id = $1 order by at, id', [id]),
    db.q('select * from links where bill_id = $1 and created_by = $2 order by created_at desc', [id, me]),
  ]);
  const on = peopleOn(bill).includes(me);
  const live = bill.status === 'active' && !group?.deleted;
  const keeper = at.keepers.includes(me) && !group?.deleted;
  const hide = (x: Row | null) => (x && !on ? { ...x, upiRef: undefined } : x ?? undefined);
  return {
    bill: forEyes(bill, me),
    history: history.map(h => ({ id: h.id, by: h.by_person, what: h.what, reason: h.reason ?? undefined, before: hide(h.before), after: hide(h.after), version: h.version, at: +h.at })),
    comments: comments.map(c => ({ id: c.id, by: c.by_person, text: c.text, at: +c.at, disputeId: c.dispute_id ?? undefined })),
    links: links.map(toBillLink),
    // On a deleted bill, `delete` means they may restore it.
    can: { edit: keeper && live, delete: keeper, reply: on && bill.status === 'active', seeReceipt: on && !!bill.receiptId },
  };
}

export const routes: Route[] = [
  get('/bills', {}, ctx => list(ctx.me.personId, ctx.query)),
  get('/bills/:id', {}, ctx => detail(ctx.me.personId, idFrom(ctx.params.id))),

  post('/bills', { body: z.object({ changeId, id: pid, bill: billInput }) }, async (ctx, o) => {
    const bill = checkBill(o.bill);
    return change(ctx.me.personId, o.changeId, async tx => ({ bill: await create(tx, o.id, bill) }));
  }),

  put('/bills/:id', { body: z.object({ changeId, version: z.int(), reason, bill: billInput }) }, async (ctx, o) => {
    const id = idFrom(ctx.params.id);
    const bill = checkBill(o.bill);
    return change(ctx.me.personId, o.changeId, async tx => ({ bill: await edit(tx, id, o.version, o.reason, bill) }));
  }),

  del('/bills/:id', { body: z.object({ changeId, reason: longText(300, 'Use 300 letters or fewer').optional() }) }, async (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => ({ bill: await remove(tx, id, o.reason) }));
  }),

  post('/bills/:id/restore', { body: z.object({ changeId }) }, async (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => ({ bill: await restore(tx, id) }));
  }),

  post('/bills/:id/reply', { body: z.object({ changeId, reply: z.enum(['accept', 'dispute', 'question']), text: words.optional(), version: z.int() }) }, async (ctx, o) => {
    const billId = idFrom(ctx.params.id);
    const personId = ctx.me.personId;
    return change(personId, o.changeId, async tx => ({ bill: await replyToBill(tx, { billId, personId, reply: o.reply, text: o.text, version: o.version }) }));
  }),

  post('/bills/:id/comments', { perMinute: 30, body: z.object({ changeId, text: words }) }, async (ctx, o) => {
    const billId = idFrom(ctx.params.id);
    const personId = ctx.me.personId;
    return change(personId, o.changeId, async tx => ({ bill: await commentOnBill(tx, { billId, personId, text: o.text }) }));
  }),

  post('/bills/:id/resolve', { body: z.object({ changeId, disputeId: pid, text: words.optional() }) }, async (ctx, o) => {
    const billId = idFrom(ctx.params.id);
    const personId = ctx.me.personId;
    return change(personId, o.changeId, async tx => ({ bill: await resolveDispute(tx, { billId, personId, disputeId: o.disputeId, text: o.text }) }));
  }),
];
