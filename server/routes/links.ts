import { z } from 'zod';
import { DIRECT } from '../../shared/money/types';
import { loadBill } from '../billCore';
import { MAX_TOTAL, longText, pid } from '../billInput';
import { replyToBill } from '../billReplies';
import { change, type Tx } from '../change';
import { db } from '../db';
import { Fail, invalid, notAllowed, notFound } from '../errors';
import { requireAppCheck } from '../google';
import { changeId, newCode, newId, sha256 } from '../ids';
import { limit } from '../limits';
import { findLink, giveCode, markOpened, oweOnBill, saveLink, viewOf, type OpenLink } from '../links';
import { decidePayment, latestPayment, lockFor, recordPayment } from '../paymentCore';
import { canSeePayment, idFrom, peopleOn } from '../read';
import { get, post, type Ctx, type Route } from '../router';
import { canSeeReceipt, imageResponse } from './receipts';

const guestOnly = async (tx: Tx, personId: string, field?: string) => {
  const p = await tx.one('select kind, merged_into from people where id = $1', [personId]);
  if (p?.kind === 'user' || p?.merged_into) throw invalid('This person is on Split. They can answer in the app', field);
  if (p?.kind !== 'guest') throw invalid('Links are only for friends who are not on Split', field);
};

/** Saves the link, then answers with its address. The code itself is never stored, not even in the saved answer. */
async function make(ctx: Ctx, id: string, run: (tx: Tx, codeHash: string) => Promise<{ id: string }>) {
  const code = newCode();
  const made = await change(ctx.me.personId, id, async tx => ({ id: (await run(tx, sha256(code))).id as string }));
  return { link: await giveCode(made.id, sha256(code)), url: `${ctx.req.headers.get('origin')}/#/open/${code}` };
}

/** Each code has its own limit, on top of the one for each address, so many addresses together cannot wear one out. */
const slow = (code: string, what: string, max: number, seconds: number) => limit(`link-${what}:${sha256(code)}`, max, seconds);

/** "I already paid": waits until the receiver confirms, like any other payment. */
async function sayPaid(tx: Tx, link: OpenLink, o: { to?: string; amount?: number; method?: 'upi' | 'cash'; text?: string }) {
  if (!o.method) throw invalid('Choose UPI or cash', 'method');
  const b = (await tx.one('select group_id from bills where id = $1', [link.billId]))!;
  const to = o.to ?? (await oweOnBill(tx, link.billId!, link.guest)).owe[0]?.to;
  if (!to || to === link.guest) throw invalid('Nothing is left to pay for this bill', 'to');
  const scope = (b.group_id as string | null) ?? DIRECT;
  // The guest is on the bill, so holding the group, or the guest for a direct bill, also keeps the bill still.
  await lockFor(tx, { from: link.guest, to, allocations: [{ scope, amount: 1 }] });
  const { owe } = await oweOnBill(tx, link.billId!, link.guest);
  const open = owe.find(x => x.to === to);
  if (!open) throw invalid('Nothing is left to pay this person for this bill', 'to');
  if (!open.onSplit) throw invalid('This person is not on Split, so they cannot confirm a payment here', 'to');
  const amount = o.amount ?? open.amount;
  if (amount > open.amount) throw invalid('This is more than what is left to pay for this bill', 'amount');
  const { today } = (await tx.one("select to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD') today"))!;
  await recordPayment(tx, newId(), { from: link.guest, to, amount, method: o.method, date: today, note: o.text || undefined, allocations: [{ scope, amount }] }, link.billId!);
}

export const routes: Route[] = [
  post('/bills/:id/links', { perMinute: 30, body: z.object({ changeId, personId: pid }) }, (ctx, o) => {
    const billId = idFrom(ctx.params.id);
    const me = ctx.me.personId;
    return make(ctx, o.changeId, async (tx, codeHash) => {
      const { bill, group } = await loadBill(tx, me, billId);
      if (!peopleOn(bill).includes(me) && bill.createdBy !== me) throw notAllowed('Only people on this bill can share it');
      if (bill.status === 'deleted' || group?.deleted) throw invalid('This bill was deleted');
      if (!peopleOn(bill).includes(o.personId)) throw invalid('This person is not on the bill', 'personId');
      await guestOnly(tx, o.personId, 'personId');
      return saveLink(tx, codeHash, { billId, personId: o.personId }) as Promise<{ id: string }>;
    });
  }),

  post('/payments/:id/links', { perMinute: 30, body: z.object({ changeId }) }, (ctx, o) => {
    const paymentId = idFrom(ctx.params.id);
    const me = ctx.me.personId;
    return make(ctx, o.changeId, async (tx, codeHash) => {
      if (!(await canSeePayment(tx, me, paymentId))) throw notFound();
      const p = (await latestPayment(tx, paymentId))!;
      if (p.from !== me && p.recordedBy !== me) throw notAllowed('Only the person who paid can ask for this confirmation');
      if (p.status !== 'pending') throw invalid('This payment is not waiting for an answer');
      await guestOnly(tx, p.to);
      return saveLink(tx, codeHash, { paymentId, personId: p.to }) as Promise<{ id: string }>;
    });
  }),

  post('/links/:id/cancel', { body: z.object({ changeId }) }, async (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => {
      const l = await tx.one('update links set cancelled_at = coalesce(cancelled_at, now()) where id = $1 and created_by = $2 returning bill_id, payment_id', [id, tx.by]);
      if (!l) throw notFound();
      tx.touch([tx.by], l.bill_id ? 'bill' : 'payment', l.bill_id ?? l.payment_id);
      return {};
    });
  }),

  get('/open/:code', { public: true, perMinute: 30 }, async ctx => {
    await slow(ctx.params.code, 'open', 60, 60);
    const link = await findLink(db, ctx.params.code);
    await markOpened(link);
    return viewOf(link);
  }),

  get('/open/:code/receipt', { public: true, perMinute: 30 }, async ctx => {
    await slow(ctx.params.code, 'receipt', 100, 3600);
    const link = await findLink(db, ctx.params.code);
    const r = await db.one('select id from receipts where (bill_id = $1 or payment_id = $2) and removed_at is null order by created_at desc limit 1', [link.billId, link.paymentId]);
    const file = r && (await canSeeReceipt(db, link.guest, r.id));
    if (!file) throw notFound();
    const image = await imageResponse(file);
    // Not kept by the browser, so a cancelled link really stops showing it.
    image.headers.set('cache-control', 'no-store');
    return image;
  }),

  post('/open/:code', {
    public: true, perMinute: 10,
    body: z.object({
      changeId, reply: z.enum(['accept', 'dispute', 'question', 'paid', 'confirm', 'reject']), text: longText(500, 'Use 500 letters or fewer').optional(),
      amount: z.int('Amounts must be whole paise').min(1, 'Enter an amount').max(MAX_TOTAL, 'That amount is too large').optional(),
      to: pid.optional(), method: z.enum(['upi', 'cash'], 'Choose UPI or cash').optional(), version: z.int().optional(),
    }),
  }, async (ctx, o) => {
    await slow(ctx.params.code, 'answer', 60, 3600);
    await requireAppCheck(ctx.req);
    const { guest } = await findLink(db, ctx.params.code);
    // The guest is the one acting, so history and Activity show their name. The answer is read afterwards, never saved with the change.
    await change(guest, o.changeId, async tx => {
      const link = await findLink(tx, ctx.params.code, true);
      const { reply, text } = o;
      if ((link.kind === 'payment') !== (reply === 'confirm' || reply === 'reject')) throw invalid('This link cannot be used for that');
      try {
        if (reply === 'paid') await sayPaid(tx, link, o);
        else if (reply === 'confirm' || reply === 'reject') await decidePayment(tx, link.paymentId!, { confirm: reply === 'confirm', reason: text || 'Answered with the link', version: o.version });
        else {
          if (o.version === undefined) throw invalid('Open the link again before you answer', 'version');
          await replyToBill(tx, { billId: link.billId!, personId: guest, reply, text, version: o.version });
        }
      } catch (e) {
        // The newest record holds more than this page may show. The page loads its own view again.
        if (e instanceof Fail && e.extra.latest) throw new Fail(e.code, e.message, { field: e.extra.field });
        throw e;
      }
      await tx.q('update links set replied_at = clock_timestamp(), opened_at = coalesce(opened_at, now()) where id = $1', [link.id]);
      tx.touch([link.maker], link.billId ? 'bill' : 'payment', link.billId ?? link.paymentId ?? undefined);
      return {};
    });
    return viewOf(await findLink(db, ctx.params.code));
  }),
];
