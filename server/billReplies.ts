import type { Bill } from '../shared/api';
import { billTransfers } from '../shared/money/ledger';
import { ASKS, addHistory, assertLive, latest, loadBill, lockBill, settleFrom, viewers, type Loaded } from './billCore';
import type { Tx } from './change';
import { Fail, invalid, notAllowed } from './errors';
import { newId } from './ids';
import { peopleOn } from './read';

/*
 * Answers to a bill. The app and the links for people without an account both use these.
 * Run them inside change(personId, ...), so history shows the right person. They take the lock themselves.
 */

type Item = Bill['disputes'][number];
const openItem = (bill: Bill, by: string) => bill.disputes.find(d => d.by === by && d.state === 'open');
/** Enough of what was said for an alert. The rest is on the bill. */
const short = (s: string) => (s.length > 140 ? s.slice(0, 139) + '…' : s);

async function say(tx: Tx, billId: string, personId: string, text: string, disputeId?: string) {
  await tx.q('insert into bill_comments (id, bill_id, dispute_id, by_person, text, at) values ($1, $2, $3, $4, $5, clock_timestamp())', [newId(), billId, disputeId ?? null, personId, text]);
}
const close = (tx: Tx, item: Item, by: string) => tx.q("update disputes set state = 'resolved', resolved_at = clock_timestamp(), resolved_by = $2 where id = $1", [item.id, by]);
const setReply = (tx: Tx, bill: Bill, personId: string, reply: 'accepted' | 'review') =>
  tx.q('update bill_shares set reply = $3, reply_version = $4, replied_at = now() where bill_id = $1 and person_id = $2', [bill.id, personId, reply, bill.version]);

async function finish(tx: Tx, at: Loaded): Promise<Bill> {
  tx.touch(await viewers(tx, at), 'bill', at.bill.id);
  return latest(tx, at.bill.id);
}

export async function replyToBill(tx: Tx, o: { billId: string; personId: string; reply: 'accept' | 'dispute' | 'question'; text?: string; version: number }): Promise<Bill> {
  const { billId, personId: me, reply } = o;
  const text = o.text?.trim();
  const at = await lockBill(tx, me, billId);
  const { bill, group, keepers } = at;
  if (!peopleOn(bill).includes(me)) throw notAllowed('Only people on this bill can answer it');
  if (bill.status === 'deleted') throw invalid('This bill was deleted');
  if (o.version !== bill.version) throw new Fail('conflict', 'This bill has changed. Look at it again before you answer', { latest: bill });
  if (reply !== 'accept' && !text) throw invalid(reply === 'dispute' ? 'Say what is wrong' : 'Write your question', 'text');

  const mine = openItem(bill, me);
  const can = await viewers(tx, at);
  const facts = { title: bill.title, total: bill.total, share: bill.shares[me] ?? 0 };
  const note = { billId, groupId: bill.groupId ?? undefined };

  if (reply === 'accept') {
    await tx.settle({ person: me, billId, kinds: ASKS });
    if (bill.replies[me] === 'accepted' && !mine) return bill;
    await setReply(tx, bill, me, 'accepted');
    if (mine) {
      await close(tx, mine, me);
      await settleFrom(tx, billId, me);
    }
    if (text) await say(tx, billId, me, text, mine?.id);
    await addHistory(tx, bill, 'accepted');
    for (const to of keepers) if (can.has(to)) tx.note({ ...note, to, kind: mine?.kind === 'dispute' ? 'dispute-resolved' : 'bill-accepted', data: facts });
    return finish(tx, at);
  }

  // One open item each. More words about it are added to the same conversation, so nothing typed is lost.
  if (mine && (mine.kind === 'dispute' || reply === 'question')) return comment(tx, at, me, text!);
  if (reply === 'dispute' && group?.deleted) throw invalid('This group was deleted. Restore it first');

  if (mine) {
    await close(tx, mine, me);
    await settleFrom(tx, billId, me);
  }
  const id = newId();
  await tx.q('insert into disputes (id, bill_id, by_person, kind, opened_at) values ($1, $2, $3, $4, clock_timestamp())', [id, billId, me, reply]);
  await say(tx, billId, me, text!, id);
  await addHistory(tx, bill, reply === 'dispute' ? 'disputed' : 'asked', { reason: text });
  const told = new Set(keepers);
  if (reply === 'dispute') {
    // A dispute is an answer. A question is not: the person is still asked to accept.
    await tx.settle({ person: me, billId, kinds: ASKS });
    if (bill.replies[me] === 'accepted') await setReply(tx, bill, me, 'review');
    // Whoever this money was set aside for should know why their balance moved.
    for (const t of billTransfers({ ...bill, disputedBy: [] })) if (t.from === me || t.to === me) told.add(t.from === me ? t.to : t.from);
  }
  for (const to of told) if (can.has(to)) tx.note({ ...note, to, kind: reply, needsAction: keepers.includes(to), data: { ...facts, reason: short(text!) } });
  return finish(tx, at);
}

/** Anyone who can see the bill may write. No balance moves, so nothing is locked. */
export async function commentOnBill(tx: Tx, o: { billId: string; personId: string; text: string }): Promise<Bill> {
  const text = o.text.trim();
  if (!text) throw invalid('Write something first', 'text');
  return comment(tx, await loadBill(tx, o.personId, o.billId), o.personId, text);
}

async function comment(tx: Tx, at: Loaded, me: string, text: string): Promise<Bill> {
  const { bill, keepers } = at;
  const item = openItem(bill, me) ?? bill.disputes.findLast(d => d.state === 'open');
  await say(tx, bill.id, me, text, item?.id);
  // Writing back answers a question. A dispute still needs to be sorted out.
  if (keepers.includes(me)) await tx.settle({ person: me, billId: bill.id, kinds: ['question'] });
  const can = await viewers(tx, at);
  for (const to of new Set([...peopleOn(bill), ...keepers])) {
    if (can.has(to)) tx.note({ to, kind: 'comment', billId: bill.id, groupId: bill.groupId ?? undefined, data: { title: bill.title, reason: short(text) } });
  }
  return finish(tx, at);
}

/**
 * Ends a dispute or question, so the share counts again.
 * The person who raised it can do so at any time. A keeper of the bill can only after replying or fixing the bill.
 */
export async function resolveDispute(tx: Tx, o: { billId: string; personId: string; disputeId: string; text?: string }): Promise<Bill> {
  const { billId, personId: me } = o;
  const text = o.text?.trim();
  const at = await lockBill(tx, me, billId);
  const { bill, keepers } = at;
  assertLive(at);
  const item = bill.disputes.find(d => d.id === o.disputeId);
  if (!item) throw invalid('This was not found on the bill');
  const own = item.by === me;
  if (!own && !keepers.includes(me)) throw notAllowed('Only the person who raised this, whoever added the bill or the group owner can close it');
  // Two people closing it together both get the answer they wanted.
  if (item.state === 'resolved') return bill;

  if (!own && !text) {
    const answered = await tx.one(
      `select 1 from disputes d where d.id = $1 and (
         exists (select 1 from bill_comments c where c.bill_id = d.bill_id and c.by_person = $2 and c.at > d.opened_at)
         or exists (select 1 from bill_history h where h.bill_id = d.bill_id and h.what = 'edited' and h.at > d.opened_at))`,
      [item.id, me],
    );
    if (!answered) throw invalid('Reply or fix the bill first, then mark it as sorted out', 'text');
  }
  if (text) await say(tx, billId, me, text, item.id);
  await close(tx, item, me);
  await settleFrom(tx, billId, item.by);
  await addHistory(tx, bill, 'resolved', { reason: text });

  const dispute = item.kind === 'dispute';
  // Taking back your own dispute means you agree with the bill.
  if (own && dispute) {
    await setReply(tx, bill, me, 'accepted');
    await tx.settle({ person: me, billId, kinds: ASKS });
  }
  const can = await viewers(tx, at);
  const facts = { title: bill.title, total: bill.total, share: bill.shares[item.by] ?? 0, reason: text ? short(text) : null };
  for (const to of new Set([...keepers, item.by])) {
    // Their share counts again, so they are asked to look once more. They may dispute it again.
    if (can.has(to)) tx.note({ to, kind: 'dispute-resolved', needsAction: dispute && !own && to === item.by, billId, groupId: bill.groupId ?? undefined, data: facts });
  }
  return finish(tx, at);
}
