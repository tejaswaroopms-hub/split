import { z } from 'zod';
import type { Page, Payment, PaymentDetail, PaymentInput } from '../../shared/api';
import { sum } from '../../shared/money/split';
import { DIRECT } from '../../shared/money/types';
import { MAX_TOTAL, longText, pid, reason } from '../billInput';
import { change } from '../change';
import { db } from '../db';
import { invalid, notFound } from '../errors';
import { changeId } from '../ids';
import { cancelPayment, correctPayment, decidePayment, latestPayment, lockFor, recordPayment, whatCan } from '../paymentCore';
import { canSeePayment, idFrom, readPayments, toBillLink } from '../read';
import { get, post, put, type Route } from '../router';

const PAGE = 30;
const big = 'That amount is too large';
const paymentInput = z.object({
  from: pid, to: pid,
  amount: z.int('Amounts must be whole paise').min(1, 'Enter an amount').max(MAX_TOTAL, big),
  method: z.enum(['upi', 'cash'], 'Choose UPI or cash'),
  date: z.iso.date('Choose a date'),
  note: longText(500, 'Use 500 letters or fewer').optional(),
  allocations: z.array(z.object({ scope: z.literal(DIRECT).or(pid), amount: z.int('Amounts must be whole paise').min(-MAX_TOTAL, big).max(MAX_TOTAL, big) })).min(1, 'Choose which balance this payment is for').max(100),
  receiptId: pid.optional(),
  upiRef: z.string().regex(/^\d{12}$/, 'A UPI reference has 12 digits').optional(),
});

/** Checks that need no database. What is owed is checked later, inside the lock. */
function checkPayment(p: PaymentInput): PaymentInput {
  if (p.from === p.to) throw invalid('Choose two different people', 'to');
  const day = Date.parse(p.date + 'T00:00:00Z');
  // India is ahead of UTC, so its new day starts earlier.
  if (day < Date.UTC(2000, 0, 1) || day > Date.now() + 86_400_000) throw invalid('Choose the day the payment was made', 'date');
  if (new Set(p.allocations.map(a => a.scope)).size !== p.allocations.length) throw invalid('The same balance is listed twice', 'allocations');
  if (p.allocations.some(a => a.amount === 0) || sum(p.allocations.map(a => a.amount)) !== p.amount) throw invalid('The parts do not add up to the amount', 'allocations');
  return { ...p, note: p.note || undefined };
}

const cursor = z.tuple([z.iso.date(), z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?[+-]\d\d(:?\d\d)?$/), z.uuid()]);
function readCursor(s: string | null) {
  if (!s) return [null, null, null];
  try { return cursor.parse(JSON.parse(Buffer.from(s, 'base64url').toString())); } catch { throw invalid('Start the list again from the top', 'before'); }
}

/** With `person`: payments between the two of you. With `group`: payments in that group. Otherwise all you may see. */
async function list(me: string, q: URLSearchParams): Promise<Page<Payment>> {
  const person = q.get('person') && idFrom(q.get('person')!);
  const group = q.get('group') && idFrom(q.get('group')!);
  // Someone who left still has their own payments. A stranger learns nothing, not even that the group exists.
  if (group && !(await db.one('select 1 from group_members where group_id = $1 and person_id = $2', [group, me]))) throw notFound();
  const [day, at, id] = readCursor(q.get('before'));
  const rows = await db.q(
    `select p.id, p.date, p.created_at::text at from payments p
     where (p.from_person = $1 or p.to_person = $1 or exists (
         select 1 from payment_parts t join group_members m on m.group_id = t.group_id where t.payment_id = p.id and m.person_id = $1 and m.status in ('invited', 'active')))
       and ($2::uuid is null or (p.from_person = $1 and p.to_person = $2) or (p.from_person = $2 and p.to_person = $1))
       and ($3::uuid is null or exists (select 1 from payment_parts t where t.payment_id = p.id and t.group_id = $3))
       and ($4::text is null or (p.date, p.created_at, p.id) < ($4::date, $5::timestamptz, $6::uuid))
     order by p.date desc, p.created_at desc, p.id desc limit ${PAGE + 1}`,
    [me, person || null, group || null, day, at, id],
  );
  const page = rows.slice(0, PAGE);
  const last = page[PAGE - 1];
  return {
    items: (await readPayments(db, page.map(r => r.id))).map(p => forEyes(p, me)),
    next: rows.length > PAGE ? Buffer.from(JSON.stringify([last.date, last.at, last.id])).toString('base64url') : undefined,
  };
}

/** Group members may see a payment in their group, but its UPI reference is only for the two people. */
const forEyes = (p: Payment, me: string): Payment => (p.from === me || p.to === me ? p : { ...p, upiRef: undefined });

async function detail(me: string, id: string): Promise<PaymentDetail> {
  if (!(await canSeePayment(db, me, id))) throw notFound();
  const payment = (await latestPayment(db, id))!;
  const [history, links, can] = await Promise.all([db.q('select * from payment_history where payment_id = $1 order by at, id', [id]),
    db.q('select * from links where payment_id = $1 and created_by = $2 order by created_at desc', [id, me]), whatCan(db, payment, me)]);
  const hide = (x: Partial<Payment> | null) => (x && payment.from !== me && payment.to !== me ? { ...x, upiRef: undefined } : x ?? undefined);
  return {
    payment: forEyes(payment, me), can, links: links.map(toBillLink),
    history: history.map(h => ({ id: h.id, by: h.by_person, what: h.what, reason: h.reason ?? undefined, before: hide(h.before), after: hide(h.after), at: +h.at })),
  };
}

export const routes: Route[] = [
  get('/payments', {}, ctx => list(ctx.me.personId, ctx.query)),
  get('/payments/:id', {}, ctx => detail(ctx.me.personId, idFrom(ctx.params.id))),

  post('/payments', { perMinute: 60, body: z.object({ changeId, id: pid, payment: paymentInput }) }, async (ctx, o) => {
    const p = checkPayment(o.payment);
    return change(ctx.me.personId, o.changeId, async tx => {
      await lockFor(tx, p);
      return { payment: await recordPayment(tx, o.id, p) };
    });
  }),

  // `version` is optional: with it, an answer about an amount that has just been corrected is refused.
  post('/payments/:id/decide', { body: z.object({ changeId, confirm: z.boolean(), reason: longText(300, 'Use 300 letters or fewer').optional(), version: z.int().optional() }) }, async (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => ({ payment: await decidePayment(tx, id, o) }));
  }),

  put('/payments/:id', { body: z.object({ changeId, version: z.int(), reason, payment: paymentInput }) }, async (ctx, o) => {
    const id = idFrom(ctx.params.id);
    const payment = checkPayment(o.payment);
    return change(ctx.me.personId, o.changeId, async tx => ({ payment: await correctPayment(tx, id, { version: o.version, reason: o.reason, payment }) }));
  }),

  post('/payments/:id/cancel', { body: z.object({ changeId, reason }) }, async (ctx, o) => {
    const id = idFrom(ctx.params.id);
    return change(ctx.me.personId, o.changeId, async tx => ({ payment: await cancelPayment(tx, id, o.reason) }));
  }),
];
