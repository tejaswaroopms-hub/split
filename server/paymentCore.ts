import type { Payment, PaymentDetail, PaymentInput } from '../shared/api';
import { rupees } from '../shared/money/format';
import { sum } from '../shared/money/split';
import { DIRECT, type Allocation, type Paise } from '../shared/money/types';
import { tryAgain } from './again';
import type { Tx } from './change';
import type { Db } from './db';
import { Fail, invalid, notAllowed, notFound } from './errors';
import { newId } from './ids';
import { canSeePayment, groupPeople, readPayments, withAccounts } from './read';
import { visiblePeople } from './visible';

/*
 * Payments made elsewhere. Split only writes them down: nothing here moves money.
 * The app and the links for people without an account both use these, inside change(personId, ...).
 *
 * Who may do what
 * - The payer or the receiver records it. Recorded by the receiver, it counts at once: they are the one who knows the money came.
 *   Recorded by the payer, it waits until the receiver confirms.
 * - Two friends without the app cannot record anything, so the owner of their group does it for them. It waits until the receiver
 *   confirms with a link. The owner may cancel it, also later, but not correct it: they record a new one.
 * - Whoever recorded it may correct it. If that is the payer, the receiver is asked again, even when they had confirmed it.
 * - While it waits, whoever recorded it may cancel it. Once confirmed, only the receiver may cancel it.
 *   Taking a confirmed payment away only ever makes the payer owe more, so the one step the payer could take (correct, then
 *   cancel) costs nobody but the payer. The other person is told at every step, and every step stays in the history.
 */

const groupsOf = (parts: Allocation[]) => parts.map(a => a.scope).filter(s => s !== DIRECT);
export const latestPayment = async (db: Db, id: string): Promise<Payment | undefined> => (await readPayments(db, [id]))[0];

/** Locks what a new payment counts in. Uses the change's one lock() call. */
export const lockFor = (tx: Tx, p: Pick<PaymentInput, 'from' | 'to' | 'allocations'>) => tx.lock({ groups: groupsOf(p.allocations), people: [p.from, p.to] });

/** Locks everything a saved payment counts in, now and after a correction, then reads it. Answers 404 to anyone who may not see it. */
async function lockPayment(tx: Tx, id: string, next: Allocation[] = []): Promise<Payment> {
  const before = await latestPayment(tx, id);
  if (!before) throw notFound();
  const groups = [...new Set(groupsOf([...before.allocations, ...next]))];
  await tx.lock({ groups, people: [before.from, before.to] });
  const p = (await latestPayment(tx, id))!;
  if (p.from !== before.from || p.to !== before.to || groupsOf(p.allocations).some(g => !groups.includes(g))) throw tryAgain();
  if (!(await canSeePayment(tx, tx.by, id))) throw notFound();
  return p;
}

/**
 * What can still be paid in each scope. `pay` is what `from` owes `to`, `clear` is what `to` owes `from`.
 * Payments that wait for an answer are already taken off, so together they can never be more than what is owed.
 */
export async function roomFor(db: Db, from: string, to: string, scopes: string[], old?: Payment): Promise<Record<string, { pay: Paise; clear: Paise }>> {
  const saved = await db.q('select scope, case when a = $1 then amount else -amount end owes from balances where scope = any($3) and ((a = $1 and b = $2) or (a = $2 and b = $1))', [from, to, scopes]);
  const waiting = await db.q(
    `select t.scope, case when p.from_person = $1 then t.amount else -t.amount end amount from payments p join payment_parts t on t.payment_id = p.id
     where p.status = 'pending' and t.scope = any($3) and p.id is distinct from $4 and ((p.from_person = $1 and p.to_person = $2) or (p.from_person = $2 and p.to_person = $1))`,
    [from, to, scopes, old?.id ?? null],
  );
  return Object.fromEntries(scopes.map(scope => {
    // A confirmed payment being corrected is already in the balance, so it is put back first.
    const counted = old?.status === 'confirmed' ? old.allocations.filter(a => a.scope === scope).map(a => a.amount) : [];
    const owes = sum([...saved.filter(r => r.scope === scope).map(r => r.owes as Paise), ...counted]);
    const parts = waiting.filter(r => r.scope === scope).map(r => r.amount as Paise);
    const left = (owed: Paise, taken: Paise[]) => Math.max(0, sum([Math.max(0, owed), ...taken.map(t => -t)]));
    return [scope, { pay: left(owes, parts.filter(a => a > 0)), clear: left(-owes, parts.filter(a => a < 0).map(a => -a)) }];
  }));
}

/** Refuses scopes the two do not share, and more than is owed in any of them. Call inside the lock. */
async function assertParts(tx: Tx, p: PaymentInput, old?: Payment) {
  const groups = groupsOf(p.allocations);
  const shared = await tx.q(
    `select g.id, g.deleted_at from groups g where g.id = any($1::uuid[])
       and (select count(*) from group_members m where m.group_id = g.id and m.person_id in ($2, $3)) = 2`,
    [groups, p.from, p.to],
  );
  if (shared.length !== groups.length) throw invalid('Choose a group that you are both in', 'allocations');
  if (shared.some(g => g.deleted_at)) throw invalid('This group was deleted. Restore it first', 'allocations');
  const room = await roomFor(tx, p.from, p.to, p.allocations.map(a => a.scope), old);
  for (const a of p.allocations) {
    const was = old?.allocations.find(x => x.scope === a.scope)?.amount ?? 0;
    // Correcting the note or lowering the amount is always fine, even when the balance has moved since.
    if (Math.sign(was) === Math.sign(a.amount) && Math.abs(a.amount) <= Math.abs(was)) continue;
    const left = a.amount > 0 ? room[a.scope].pay : room[a.scope].clear;
    if (Math.abs(a.amount) > left) throw invalid(left ? `This is more than what is owed. Up to ${rupees(left)} can be recorded here` : 'Nothing is left to pay here. Check for a payment that is not confirmed yet', 'amount');
  }
}

/** An image can be used once, by the person who added it. */
async function useReceipt(tx: Tx, paymentId: string, next: string | undefined, now?: string) {
  if (next === now) return;
  if (now) await tx.q('update receipts set removed_at = now() where id = $1', [now]);
  if (!next) return;
  const ok = await tx.one(
    'update receipts set payment_id = $2 where id = $1 and uploaded_by = $3 and bill_id is null and payment_id is null and removed_at is null returning id',
    [next, paymentId, tx.by],
  );
  if (!ok) throw invalid('This receipt image was not found. Add it again', 'receiptId');
}

const saveParts = (tx: Tx, id: string, parts: Allocation[]) =>
  tx.q('insert into payment_parts (payment_id, scope, group_id, amount) select $1, s, nullif(s, $4)::uuid, a from unnest($2::text[], $3::bigint[]) x (s, a)', [id, parts.map(a => a.scope), parts.map(a => a.amount), DIRECT]);

async function addHistory(tx: Tx, id: string, what: 'recorded' | 'confirmed' | 'rejected' | 'corrected' | 'cancelled', more: { reason?: string; before?: object; after?: object }) {
  await tx.q(
    'insert into payment_history (id, payment_id, by_person, what, reason, before, after, at) values ($1, $2, $3, $4, $5, $6, $7, clock_timestamp())',
    [newId(), id, tx.by, what, more.reason || null, more.before ? JSON.stringify(more.before) : null, more.after ? JSON.stringify(more.after) : null],
  );
}

type Kind = 'payment-asks' | 'payment-confirmed' | 'payment-rejected' | 'payment-changed' | 'payment-cancelled';

/** Refreshes the open apps of everyone who can see the payment, and tells the other person what happened. */
async function finish(tx: Tx, id: string, kind: Kind, more: { reason?: string; before?: Paise; also?: Allocation[] } = {}): Promise<Payment> {
  const p = (await latestPayment(tx, id))!;
  const groups = [...new Set(groupsOf([...p.allocations, ...(more.also ?? [])]))];
  const near = (await Promise.all(groups.map(g => groupPeople(tx, g)))).flat();
  const can = await withAccounts(tx, [...new Set([p.from, p.to, p.recordedBy, ...near])]);
  tx.touch(can, 'payment', id);
  // Only the receiver is asked. Any other news is for the payer, and for whoever wrote it down for them.
  const told = kind === 'payment-asks' ? [p.to] : [...new Set([p.from, p.to, p.recordedBy])];
  const data = { amount: p.amount, method: p.method, reason: more.reason || null, ...(more.before !== undefined && { before: more.before }) };
  // Shown with a group's name, and quiet with a muted group, only when the whole payment is in that group.
  for (const to of told) if (can.has(to)) tx.note({ to, kind, needsAction: kind === 'payment-asks', paymentId: id, groupId: p.allocations.length === 1 ? groupsOf(p.allocations)[0] : undefined, data });
  return p;
}

/** Someone else's payment: only between two people without the app, inside one group, written down by its owner. */
async function assertForGuests(tx: Tx, p: PaymentInput) {
  const scope = p.allocations.length === 1 ? p.allocations[0].scope : DIRECT;
  const ok = scope !== DIRECT && await tx.one(
    `select 1 from groups g where g.id = $1 and g.owner_id = $2 and (
       select count(*) from group_members m join people x on x.id = m.person_id
       where m.group_id = g.id and m.status in ('invited', 'active') and x.kind = 'guest' and x.id in ($3, $4)) = 2`,
    [scope, tx.by, p.from, p.to],
  );
  if (!ok) throw notAllowed('You can only record a payment that you made or received');
}

/** Saves a new payment. Call lockFor() first. `billId`: said through a bill link, so that page can show it. */
export async function recordPayment(tx: Tx, id: string, p: PaymentInput, billId?: string): Promise<Payment> {
  const me = tx.by;
  const receiving = me === p.to;
  if (me !== p.from && !receiving) await assertForGuests(tx, p);
  const [other] = await visiblePeople(tx, me, receiving ? p.from : p.to);
  if (!other) throw invalid('This person was not found', receiving ? 'from' : 'to');
  if (other.blocked) throw invalid(`You blocked ${other.name}. Unblock them first`);
  if (await tx.one('select 1 from blocks where by_person = $1 and person_id = $2', [other.id, me])) throw notAllowed('You cannot record a payment with this person');
  if (other.kind === 'deleted' && !receiving) throw invalid('This account was deleted, so nobody can confirm the payment', 'to');
  await assertParts(tx, p);

  // The clock is read after waiting for the lock. now() is when the change began, which could be before a plan that was applied meanwhile.
  const made = await tx.one(
    `insert into payments (id, from_person, to_person, amount, method, date, note, status, recorded_by, upi_ref, created_at, decided_at)
     select $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, t, case when $8 = 'confirmed' then t end from clock_timestamp() t on conflict (id) do nothing returning id`,
    [id, p.from, p.to, p.amount, p.method, p.date, p.note ?? null, receiving ? 'confirmed' : 'pending', me, p.upiRef ?? null],
  );
  if (!made) throw new Fail('conflict', 'This payment was already saved');
  await saveParts(tx, id, p.allocations);
  await useReceipt(tx, id, p.receiptId);
  await addHistory(tx, id, 'recorded', { after: { amount: p.amount, method: p.method, date: p.date, allocations: p.allocations, status: receiving ? 'confirmed' : 'pending', ...(billId && { billId }) } });
  return finish(tx, id, receiving ? 'payment-confirmed' : 'payment-asks');
}

const conflict = (message: string, latest: Payment) => new Fail('conflict', message, { latest });

/** The receiver says whether the money came. It counts even when the balance has changed since: it may then turn the other way. */
export async function decidePayment(tx: Tx, id: string, o: { confirm: boolean; reason?: string; version?: number }): Promise<Payment> {
  const p = await lockPayment(tx, id);
  if (p.to !== tx.by) throw notAllowed('Only the person who receives the money can answer this');
  const status = o.confirm ? 'confirmed' : 'rejected';
  if (p.status !== 'pending') {
    // Pressed on two phones: both get the answer they wanted, and it counts once.
    if (p.status === status) return p;
    throw conflict(p.status === 'cancelled' ? 'This payment was cancelled' : 'This payment was already answered', p);
  }
  if (o.version !== undefined && o.version !== p.version) throw conflict('This payment has changed. Look at it again before you answer', p);
  await tx.q('update payments set status = $2, decided_at = clock_timestamp(), version = version + 1 where id = $1', [id, status]);
  await addHistory(tx, id, status, { reason: o.reason, before: { status: 'pending' }, after: { status } });
  await tx.settle({ paymentId: id, kinds: ['payment-asks'] });
  return finish(tx, id, `payment-${status}`, { reason: o.reason });
}

const FIELDS = ['amount', 'method', 'date', 'note', 'allocations', 'receiptId', 'upiRef'] as const;
const text = (v: unknown) => JSON.stringify(Array.isArray(v) ? v.map((a: Allocation) => [a.scope, a.amount]).sort() : v ?? null);

export async function correctPayment(tx: Tx, id: string, o: { version: number; reason: string; payment: PaymentInput }): Promise<Payment> {
  const next = o.payment;
  const old = await lockPayment(tx, id, next.allocations);
  if (old.recordedBy !== tx.by) throw notAllowed('Only the person who recorded this payment can correct it');
  if (byAnother(old, tx.by)) throw notAllowed('Cancel this payment and record a new one');
  if (old.version !== o.version) throw conflict('This payment has changed. Look at it again before you correct it', old);
  if (old.status === 'rejected' || old.status === 'cancelled') throw invalid('This payment is closed. Record a new one instead');
  if (next.from !== old.from || next.to !== old.to) throw invalid('The two people cannot be changed. Cancel this payment and record a new one', 'to');
  const changed = FIELDS.filter(f => text(old[f]) !== text(next[f]));
  if (!changed.length) throw invalid('Nothing has changed yet');
  await assertLive(tx, old);
  await assertParts(tx, next, old);

  const status = tx.by === old.from ? 'pending' : 'confirmed';
  await tx.q(
    `update payments set amount = $2, method = $3, date = $4, note = $5, upi_ref = $6, status = $7, version = version + 1,
       decided_at = case when $7 = 'confirmed' then clock_timestamp() end where id = $1`,
    [id, next.amount, next.method, next.date, next.note ?? null, next.upiRef ?? null, status],
  );
  await tx.q('delete from payment_parts where payment_id = $1', [id]);
  await saveParts(tx, id, next.allocations);
  await useReceipt(tx, id, next.receiptId, old.receiptId);
  const pick = (x: Partial<Payment>, s: string) => ({ ...Object.fromEntries(changed.map(f => [f, x[f]])), ...(old.status !== status && { status: s }) });
  await addHistory(tx, id, 'corrected', { reason: o.reason, before: pick(old, old.status), after: pick(next, status) });
  await tx.settle({ paymentId: id, kinds: ['payment-asks'] });
  return finish(tx, id, status === 'pending' ? 'payment-asks' : 'payment-changed', { reason: o.reason, before: old.amount, also: old.allocations });
}

/** Written down by the group's owner for two friends without the app. */
const byAnother = (p: Payment, me: string) => p.recordedBy === me && p.from !== me && p.to !== me;
/** See the rules at the top of this file. */
const mayCancel = (p: Payment, me: string) => (p.status === 'pending' && p.recordedBy === me) || (p.status === 'confirmed' && (p.to === me || byAnother(p, me)));

export async function cancelPayment(tx: Tx, id: string, reason: string): Promise<Payment> {
  const p = await lockPayment(tx, id);
  if (p.from !== tx.by && p.to !== tx.by && !byAnother(p, tx.by)) throw notAllowed('Only the two people of this payment can change it');
  if (p.status === 'cancelled') return p;
  if (p.status === 'rejected') throw invalid('This payment was marked as not received, so it does not count already');
  if (!mayCancel(p, tx.by)) throw notAllowed(p.status === 'confirmed' ? 'This payment was confirmed. Only the person who received it can cancel it' : 'Only the person who recorded this payment can cancel it. You can say that it was not received');
  await assertLive(tx, p);
  await tx.q("update payments set status = 'cancelled', version = version + 1 where id = $1", [id]);
  await addHistory(tx, id, 'cancelled', { reason, before: { status: p.status }, after: { status: 'cancelled' } });
  await tx.settle({ paymentId: id, kinds: ['payment-asks'] });
  return finish(tx, id, 'payment-cancelled', { reason });
}

const inDeletedGroup = (db: Db, p: Payment) => db.one('select 1 from groups where id = any($1::uuid[]) and deleted_at is not null limit 1', [groupsOf(p.allocations)]);
/** A deleted group has no balances, and none may appear in it again. */
async function assertLive(tx: Tx, p: Payment) {
  if (await inDeletedGroup(tx, p)) throw invalid('This group was deleted. Restore it first');
}

export async function whatCan(db: Db, p: Payment, me: string): Promise<PaymentDetail['can']> {
  const live = !(await inDeletedGroup(db, p));
  return {
    decide: p.status === 'pending' && p.to === me,
    correct: live && p.recordedBy === me && !byAnother(p, me) && (p.status === 'pending' || p.status === 'confirmed'),
    cancel: live && mayCancel(p, me),
  };
}
