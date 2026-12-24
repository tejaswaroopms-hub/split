import type { Bill, BillLink, Group, Payment } from '../shared/api';
import type { Db, Row } from './db';
import { notFound } from './errors';
import { isId } from './ids';

/** Turns database rows into the types in shared/api.ts, and answers "may this person see it?". */

/** An id from the address. Anything that is not an id cannot exist, so it answers 404. */
export const idFrom = (s: string) => {
  if (!isId(s)) throw notFound();
  return s.toLowerCase();
};

/** The ids of every bill $1 may see: bills they are on, and every bill in groups they belong to now. */
export const BILLS_I_SEE = `(
  select bill_id from bill_shares where person_id = $1
  union select bill_id from bill_payers where person_id = $1
  union select x.id from bills x join group_members m on m.group_id = x.group_id where m.person_id = $1 and m.status in ('invited', 'active'))`;

const inOrder = <T extends { id: string }>(ids: string[], items: T[]): T[] => {
  const by = new Map(items.map(i => [i.id, i]));
  return ids.flatMap(i => by.get(i) ?? []);
};
/** json_build_object turns dates into text, so ask for milliseconds instead. */
const ms = (column: string) => `floor(extract(epoch from ${column}) * 1000)::bigint`;

export async function readBills(db: Db, ids: string[]): Promise<Bill[]> {
  if (!ids.length) return [];
  const rows = await db.q(
    `select b.*,
       (select json_agg(json_build_object('id', p.person_id, 'amount', p.amount) order by p.position) from bill_payers p where p.bill_id = b.id) payers,
       (select json_agg(json_build_object('id', s.person_id, 'amount', s.amount, 'reply', s.reply) order by s.position) from bill_shares s where s.bill_id = b.id) people,
       (select coalesce(json_agg(json_build_object('id', d.id, 'by', d.by_person, 'kind', d.kind, 'state', d.state, 'at', ${ms('d.opened_at')}) order by d.opened_at, d.id), '[]') from disputes d where d.bill_id = b.id) disputes,
       (select r.id from receipts r where r.bill_id = b.id and r.removed_at is null order by r.created_at desc limit 1) receipt_id
     from bills b where b.id = any($1::uuid[])`,
    [ids],
  );
  return inOrder(ids, rows.map((b: Row): Bill => ({
    id: b.id, title: b.title, total: b.total, date: b.date, category: b.category, note: b.note ?? undefined, groupId: b.group_id,
    payers: b.payers, participants: b.people.map((s: Row) => s.id), method: b.method, input: b.input,
    shares: Object.fromEntries(b.people.map((s: Row) => [s.id, s.amount])),
    replies: Object.fromEntries(b.people.map((s: Row) => [s.id, s.reply])),
    status: b.status, version: b.version, createdBy: b.created_by, createdAt: +b.created_at, updatedAt: +b.updated_at,
    disputes: b.disputes, receiptId: b.receipt_id ?? undefined, upiRef: b.upi_ref ?? undefined, payee: b.payee ?? undefined,
  })));
}

export async function readPayments(db: Db, ids: string[]): Promise<Payment[]> {
  if (!ids.length) return [];
  const rows = await db.q(
    `select p.*,
       (select coalesce(json_agg(json_build_object('scope', t.scope, 'amount', t.amount) order by t.scope), '[]') from payment_parts t where t.payment_id = p.id) parts,
       (select r.id from receipts r where r.payment_id = p.id and r.removed_at is null order by r.created_at desc limit 1) receipt_id
     from payments p where p.id = any($1::uuid[])`,
    [ids],
  );
  return inOrder(ids, rows.map((p: Row): Payment => ({
    id: p.id, from: p.from_person, to: p.to_person, amount: p.amount, method: p.method, date: p.date, note: p.note ?? undefined,
    status: p.status, allocations: p.parts, recordedBy: p.recorded_by, version: p.version, createdAt: +p.created_at,
    decidedAt: p.decided_at ? +p.decided_at : undefined, receiptId: p.receipt_id ?? undefined, upiRef: p.upi_ref ?? undefined,
  })));
}

/** `me` decides `plan.canUndo`: only the group owner may undo, and only until someone records a payment in the group. */
export async function readGroups(db: Db, ids: string[], me: string): Promise<Group[]> {
  if (!ids.length) return [];
  const rows = await db.q(
    `select g.*,
       (select json_agg(json_build_object('id', m.person_id, 'status', m.status) order by m.added_at, m.person_id) from group_members m where m.group_id = g.id) members,
       (select coalesce(json_agg(json_build_object('a', w.a, 'b', w.b, 'amount', w.amount) order by w.a, w.b), '[]') from balances w where w.scope = g.id::text) owes,
       (select json_build_object('n', count(*), 'total', coalesce(sum(b.total), 0)) from bills b where b.group_id = g.id and b.status = 'active') bills,
       (select json_build_object('id', s.id, 'transfers', s.transfers, 'by', s.applied_by, 'at', ${ms('s.applied_at')}, 'canUndo', g.owner_id = $2 and not exists (
           select 1 from payment_parts t join payments p on p.id = t.payment_id
           where t.group_id = g.id and p.status in ('pending', 'confirmed') and p.created_at > s.applied_at)
           -- Undoing would bring debts back to someone who settled and left.
           and not exists (select 1 from jsonb_array_elements(s.entries) e join group_members m on m.group_id = g.id and m.person_id in ((e->>'from')::uuid, (e->>'to')::uuid) where m.status in ('left', 'removed')))
        from simplify_plans s where s.group_id = g.id and s.undone_at is null order by s.applied_at desc limit 1) plan
     from groups g where g.id = any($1::uuid[])`,
    [ids, me],
  );
  return inOrder(ids, rows.map((g: Row): Group => ({
    id: g.id, name: g.name, type: g.type, about: g.about ?? undefined, ownerId: g.owner_id, version: g.version,
    archived: !!g.archived_at, deleted: !!g.deleted_at, createdAt: +g.created_at, members: g.members ?? [],
    owes: g.owes.map((w: Row) => (w.amount > 0 ? { from: w.a, to: w.b, amount: w.amount } : { from: w.b, to: w.a, amount: -w.amount })),
    billCount: g.bills.n, spent: g.bills.total, plan: g.plan ?? undefined,
  })));
}

export const toBillLink = (l: Row): BillLink => ({
  id: l.id, personId: l.person_id, createdAt: +l.created_at, expiresAt: +l.expires_at,
  openedAt: l.opened_at ? +l.opened_at : undefined, repliedAt: l.replied_at ? +l.replied_at : undefined,
  state: l.cancelled_at ? 'cancelled' : +l.expires_at <= Date.now() ? 'expired' : 'open',
});

/** Everyone who paid for or shares a bill. */
/** The UPI reference belongs to the receipt, so only people on the bill see it. Other group members do not. */
export const forEyes = <T extends Pick<Bill, 'participants' | 'payers' | 'upiRef'>>(b: T, me: string): T => (peopleOn(b).includes(me) ? b : { ...b, upiRef: undefined });
export const peopleOn = (b: Pick<Bill, 'participants' | 'payers'>) => [...new Set([...b.participants, ...b.payers.map(p => p.id)])];

/** The same, straight from the database. */
export async function billPeople(db: Db, billId: string): Promise<string[]> {
  return (await db.q('select person_id from bill_shares where bill_id = $1 union select person_id from bill_payers where bill_id = $1', [billId])).map(r => r.person_id);
}

export type Role = 'owner' | 'member' | 'invited';
/** Null for a stranger and for someone who left or was removed. Archived and deleted groups still have roles. */
export async function groupRole(db: Db, me: string, groupId: string): Promise<Role | null> {
  const r = await db.one('select m.status, g.owner_id from group_members m join groups g on g.id = m.group_id where m.group_id = $1 and m.person_id = $2', [groupId, me]);
  if (r?.status === 'active') return r.owner_id === me ? 'owner' : 'member';
  return r?.status === 'invited' ? 'invited' : null;
}

/** Someone who left a group keeps only the bills they are on. */
export async function canSeeBill(db: Db, me: string, billId: string): Promise<boolean> {
  return !!(await db.one(
    `select 1 from bills b where b.id = $2 and (
       exists (select 1 from bill_shares where bill_id = b.id and person_id = $1) or exists (select 1 from bill_payers where bill_id = b.id and person_id = $1)
       or exists (select 1 from group_members where group_id = b.group_id and person_id = $1 and status in ('invited', 'active')))`,
    [me, billId],
  ));
}

/** The two people, and the members of any group it covers. */
export async function canSeePayment(db: Db, me: string, paymentId: string): Promise<boolean> {
  return !!(await db.one(
    `select 1 from payments p where p.id = $2 and (p.from_person = $1 or p.to_person = $1 or exists (
       select 1 from payment_parts t join group_members m on m.group_id = t.group_id
       where t.payment_id = p.id and m.person_id = $1 and m.status in ('invited', 'active')))`,
    [me, paymentId],
  ));
}

/** Which of these people have an account. Guests have no app, so they get no Activity and no live updates. */
export async function withAccounts(db: Db, people: string[]): Promise<Set<string>> {
  return new Set((await db.q("select id from people where id = any($1::uuid[]) and kind = 'user'", [people])).map(r => r.id));
}

/** Everyone in a group now, whether or not they have joined from their phone yet. */
export async function groupPeople(db: Db, groupId: string): Promise<string[]> {
  return (await db.q("select person_id from group_members where group_id = $1 and status in ('invited', 'active')", [groupId])).map(r => r.person_id);
}

