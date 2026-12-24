import type { BillLink, LinkView } from '../shared/api';
import { billTransfers, isDisputed } from '../shared/money/ledger';
import { sum } from '../shared/money/split';
import { DIRECT, type Paise } from '../shared/money/types';
import type { Tx } from './change';
import { db, type Db, type Row } from './db';
import { Fail } from './errors';
import { newId, sha256 } from './ids';
import { latestPayment, roomFor } from './paymentCore';
import { canSeeBill, canSeePayment, peopleOn, readBills, toBillLink } from './read';

/*
 * Links for friends without an account. One link speaks for one guest, about one bill or one payment.
 * Only a hash of the code is saved. A link never shows anything else about the people, the group or their other bills.
 */

export const LINK_DAYS = 30;

const stopped = () => new Fail('gone', 'This link has stopped working. It may have expired or been cancelled. Ask your friend for a new one');

export interface OpenLink { id: string; kind: 'bill' | 'payment'; billId: string | null; paymentId: string | null; guest: string; maker: string; expiresAt: number }

/**
 * The link behind a code, checked again on every use: it must be in time, not cancelled, and still about something the guest is part of.
 * Every failure gets the same answer, so a code tells nothing. `hold` takes the row, so a cancel cannot slip in while we save.
 */
export async function findLink(q: Db, code: string, hold = false): Promise<OpenLink> {
  if (!/^[\w-]{32}$/.test(code)) throw stopped();
  const l = await q.one(`select * from links where code_hash = $1 ${hold ? 'for no key update' : ''}`, [sha256(code)]);
  if (!l) throw stopped();
  const guest = (await q.one('select kind, merged_into from people where id = $1', [l.person_id]))!;
  // Links are only made for guests, so an account here means that the guest has joined since.
  if (guest.kind === 'user' || guest.merged_into) throw new Fail('gone', 'You are on Split now. Sign in to the app to see this');
  if (guest.kind !== 'guest' || l.cancelled_at || +l.expires_at <= Date.now()) throw stopped();
  const alive = l.bill_id
    ? await q.one(
      `select 1 from bills b left join groups g on g.id = b.group_id where b.id = $1 and b.status = 'active' and g.deleted_at is null and (
         exists (select 1 from bill_shares where bill_id = b.id and person_id = $2) or exists (select 1 from bill_payers where bill_id = b.id and person_id = $2))`,
      [l.bill_id, l.person_id],
    )
    : await q.one("select 1 from payments where id = $1 and to_person = $2 and status <> 'cancelled'", [l.payment_id, l.person_id]);
  // Whoever made the link must still be able to see it themselves. A link never shows more than its maker may see.
  const maker = alive && (l.bill_id ? await canSeeBill(q, l.created_by, l.bill_id) : await canSeePayment(q, l.created_by, l.payment_id));
  if (!maker) throw stopped();
  return { id: l.id, kind: l.kind, billId: l.bill_id, paymentId: l.payment_id, guest: l.person_id, maker: l.created_by, expiresAt: +l.expires_at };
}

/** Saves a new link. An older one by the same maker, for the same person and the same bill or payment, stops working. */
export async function saveLink(tx: Tx, codeHash: string, o: { billId?: string; paymentId?: string; personId: string }): Promise<Row> {
  const about = [o.billId ?? null, o.paymentId ?? null, o.personId, tx.by];
  // Two links made at the same moment must not both stay open.
  await tx.q("select pg_advisory_xact_lock(hashtextextended('link:' || $1, 0))", [about.join()]);
  await tx.q('update links set cancelled_at = now() where bill_id is not distinct from $1 and payment_id is not distinct from $2 and person_id = $3 and created_by = $4 and cancelled_at is null and expires_at > now()', about);
  const l = (await tx.one(
    `insert into links (id, code_hash, kind, bill_id, payment_id, person_id, created_by, created_at, expires_at)
     select $5, $6, $7, $1, $2, $3, $4, t, t + ${LINK_DAYS} * interval '1 day' from clock_timestamp() t returning *`,
    [...about, newId(), codeHash, o.billId ? 'bill' : 'payment'],
  ))!;
  tx.touch([tx.by], o.billId ? 'bill' : 'payment', o.billId ?? o.paymentId);
  return l;
}

/**
 * The first answer never holds the code, so pressing again after a lost connection gives the same link a new code.
 * Once someone has opened the link, its code is in use and stays.
 */
export async function giveCode(linkId: string, codeHash: string): Promise<BillLink> {
  const l = (await db.one('update links set code_hash = $2 where id = $1 and (code_hash = $2 or (opened_at is null and cancelled_at is null)) returning *', [linkId, codeHash]));
  if (!l) throw new Fail('conflict', 'This link was already used. Make a new one');
  return toBillLink(l);
}

/** The first time a link is opened, its maker sees it. */
export async function markOpened(l: OpenLink) {
  await db.q(
    `with first as (update links set opened_at = now() where id = $1 and opened_at is null returning created_by, bill_id, payment_id),
     up as (insert into feed (person_id, rev) select created_by, 1 from first on conflict (person_id) do update set rev = feed.rev + 1 returning person_id, rev)
     insert into feed_items (person_id, rev, kind, record_id) select up.person_id, up.rev, case when bill_id is null then 'payment' else 'bill' end, coalesce(bill_id, payment_id) from up, first`,
    [l.id],
  );
}

export interface Owe { to: string; amount: Paise; upi?: string; onSplit: boolean }

/**
 * What the guest still has to pay for this one bill: their part, minus payments they already recorded here,
 * and never more than what is open between the two (other bills or a Simplify plan may have changed that).
 */
export async function oweOnBill(q: Db, billId: string, guest: string): Promise<{ owe: Owe[]; paid: NonNullable<LinkView['paid']> }> {
  const [bill] = await readBills(q, [billId]);
  const disputedBy = bill.disputes.filter(d => d.kind === 'dispute' && d.state === 'open').map(d => d.by);
  const mine = billTransfers({ ...bill, disputedBy }).filter(t => t.from === guest && !isDisputed({ disputedBy }, t));
  // What was said through a bill link carries the bill in its first history line.
  const said = (await q.q(
    `select p.to_person, p.amount, p.status from payments p where p.from_person = $1 and exists (
       select 1 from payment_history h where h.payment_id = p.id and h.what = 'recorded' and h.after->>'billId' = $2) order by p.created_at, p.id`,
    [guest, billId],
  )).map(p => ({ to: p.to_person as string, amount: p.amount as Paise, status: p.status as NonNullable<LinkView['paid']>[number]['status'] }));
  const scope = bill.groupId ?? DIRECT;
  const owe: Owe[] = [];
  for (const t of mine) {
    const done = said.filter(p => p.to === t.to && (p.status === 'pending' || p.status === 'confirmed')).map(p => -p.amount);
    const amount = Math.min(sum([t.amount, ...done]), (await roomFor(q, guest, t.to, [scope]))[scope].pay);
    if (amount <= 0) continue;
    const u = await q.one('select p.kind, u.upi, u.links_show_upi from people p left join users u on u.person_id = p.id where p.id = $1', [t.to]);
    owe.push({ to: t.to, amount, upi: (u!.links_show_upi && u!.upi) || undefined, onSplit: u!.kind === 'user' });
  }
  return { owe, paid: said.filter(p => p.status !== 'cancelled') };
}

/** Only names and colours. No photos, and no ids of anything but these people. */
async function faces(q: Db, ids: string[]): Promise<LinkView['people']> {
  return (await q.q('select id, name, color from people where id = any($1::uuid[]) order by array_position($1::uuid[], id)', [[...new Set(ids)]])).map(p => ({ id: p.id, name: p.name, color: p.color }));
}

/** On this page a receipt is opened by the link, not by its id. This only says that there is one. */
const HAS_RECEIPT = 'receipt';

export async function viewOf(l: OpenLink): Promise<LinkView> {
  if (l.kind === 'payment') {
    const p = (await latestPayment(db, l.paymentId!))!;
    const people = await faces(db, [p.from, p.to]);
    const { upiRef: _, ...payment } = p;
    return {
      kind: 'payment', you: people.find(x => x.id === l.guest)!, people, expiresAt: l.expiresAt,
      payment: { ...payment, allocations: [], receiptId: p.receiptId && HAS_RECEIPT },
    };
  }
  const [[full], rows, { owe, paid }] = await Promise.all([
    readBills(db, [l.billId!]),
    db.q('select * from bill_comments where bill_id = $1 order by at, id', [l.billId]),
    oweOnBill(db, l.billId!, l.guest),
  ]);
  const { createdAt: _a, updatedAt: _b, upiRef: _c, ...bill } = full;
  const comments = rows.map(c => ({ id: c.id as string, by: c.by_person as string, text: c.text as string, at: +c.at, disputeId: (c.dispute_id as string | null) ?? undefined }));
  const people = await faces(db, [...peopleOn(full), full.createdBy, ...full.disputes.map(d => d.by), ...comments.map(c => c.by)]);
  const group = full.groupId ? await db.one('select name from groups where id = $1', [full.groupId]) : null;
  return {
    kind: 'bill', you: people.find(x => x.id === l.guest)!, people, groupName: group?.name, expiresAt: l.expiresAt,
    bill: { ...bill, groupId: null, receiptId: full.receiptId && HAS_RECEIPT }, comments,
    owe: owe.map(({ to, amount, upi }) => ({ to, amount, upi })), paid,
  };
}
