import type { ActivityKind, Bill } from '../shared/api';
import type { Tx } from './change';
import type { Db } from './db';
import { invalid, notFound } from './errors';
import { newId } from './ids';
import { billPeople, peopleOn, readBills, withAccounts } from './read';

/** A bill with everything needed to decide who may do what with it. */
export interface Loaded {
  bill: Bill;
  /** `here` is everyone in the group now, invited or active. */
  group: { ownerId: string; archived: boolean; deleted: boolean; here: string[] } | null;
  /** The people who may change the bill: whoever added it, and the group owner. Someone who left the group may not. */
  keepers: string[];
}

/** Answers 404 when `me` may not see the bill. */
export async function loadBill(db: Db, me: string, billId: string): Promise<Loaded> {
  const [bill] = await readBills(db, [billId]);
  if (!bill) throw notFound();
  const g = bill.groupId && (await db.one(
    `select owner_id, archived_at, deleted_at,
       (select coalesce(json_agg(person_id), '[]') from group_members where group_id = g.id and status in ('invited', 'active')) here
     from groups g where id = $1`,
    [bill.groupId],
  ));
  const group = g ? { ownerId: g.owner_id as string, archived: !!g.archived_at, deleted: !!g.deleted_at, here: g.here as string[] } : null;
  if (!peopleOn(bill).includes(me) && !group?.here.includes(me)) throw notFound();
  const keepers = [...new Set([bill.createdBy, ...(group ? [group.ownerId] : [])])].filter(p => !group || group.here.includes(p));
  return { bill, group, keepers };
}

/**
 * Locks everything the bill counts in, then reads it. `also` is people about to be added.
 * Uses the change's one lock() call, so do not lock before or after it.
 */
export async function lockBill(tx: Tx, me: string, billId: string, also: string[] = []): Promise<Loaded> {
  const b = await tx.one('select group_id from bills where id = $1', [billId]);
  if (!b) throw notFound();
  const people = b.group_id ? [] : [...new Set([...(await billPeople(tx, billId)), ...also])];
  await tx.lock({ groups: [b.group_id], people });
  const found = await loadBill(tx, me, billId);
  // Someone joined a direct bill while we waited, and we do not hold their lock. change() runs again on this code.
  if (!b.group_id && peopleOn(found.bill).some(p => !people.includes(p))) throw Object.assign(new Error('bill moved'), { code: '40001' });
  return found;
}

export const latest = async (tx: Db, billId: string) => (await readBills(tx, [billId]))[0];

export function assertLive({ bill, group }: Loaded) {
  if (group?.deleted) throw invalid('This group was deleted. Restore it first');
  if (bill.status === 'deleted') throw invalid('This bill was deleted. Restore it first');
}

/** Everyone with an account who can see the bill, and `also`: people who could see it a moment ago. */
export const viewers = (db: Db, { bill, group }: Loaded, also: string[] = []) => withAccounts(db, [...new Set([...peopleOn(bill), ...(group?.here ?? []), ...also])]);

// The clock is read after waiting for the lock. now() is when the change began, which could be before the thing it answers.
export async function addHistory(tx: Tx, bill: Pick<Bill, 'id' | 'version'>, what: string, more: { reason?: string; before?: Partial<Bill>; after?: Partial<Bill> } = {}) {
  await tx.q(
    'insert into bill_history (id, bill_id, version, by_person, what, reason, before, after, at) values ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp())',
    [newId(), bill.id, bill.version, tx.by, what, more.reason || null, more.before ? JSON.stringify(more.before) : null, more.after ? JSON.stringify(more.after) : null],
  );
}

/** Every question the app can ask someone about a bill they are on. */
export const ASKS: ActivityKind[] = ['bill-added', 'bill-edited', 'dispute-resolved'];

/** Closes what one person raised. tx.settle() would also close what others raised on the same bill. */
export async function settleFrom(tx: Tx, billId: string, by: string) {
  const done = await tx.q(
    `update activity set done_at = now(), read_at = coalesce(read_at, now())
     where needs_action and done_at is null and kind in ('dispute', 'question') and bill_id = $1 and by_person = $2 returning person_id`,
    [billId, by],
  );
  tx.touch(done.map(d => d.person_id), 'activity');
}
