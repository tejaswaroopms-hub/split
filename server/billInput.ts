import { z } from 'zod';
import type { BillInput } from '../shared/api';
import { computeSplit, sum, sumOf } from '../shared/money/split';
import { invalid } from './errors';
import { id } from './ids';
import { cleanName } from './text';

export const MAX_TOTAL = 999_999_900;
export const MAX_PEOPLE = 50;

/** Capital letters would make one person look like two, so ids are always small letters. */
export const pid = id.refine(s => s === s.toLowerCase(), 'That id is not valid');
const line = (max: number, message: string) => z.string().transform(cleanName).pipe(z.string().max(max, message));
/** Longer text may have line breaks, but no other hidden characters. */
export const longText = (max: number, message: string) => z.string().transform(s => s.replace(/[^\P{Cc}\n]/gu, '').trim()).pipe(z.string().max(max, message));
export const reason = longText(300, 'Use 300 letters or fewer').pipe(z.string().min(1, 'Say why you are changing this'));

const paise = z.int('Amounts must be whole paise').min(0, 'An amount cannot be below zero').max(MAX_TOTAL, 'That amount is too large');
const amounts = z.record(pid, paise);
const list = z.array(pid).max(MAX_PEOPLE, `Up to ${MAX_PEOPLE} people can share a bill`);

export const billInput = z.object({
  title: line(80, 'Use 80 letters or fewer').pipe(z.string().min(1, 'Say what the bill was for')),
  total: paise.min(1, 'Enter an amount'),
  date: z.iso.date('Choose a date'),
  category: line(40, 'Use 40 letters or fewer').pipe(z.string().min(1, 'Choose a category')),
  note: longText(500, 'Use 500 letters or fewer').optional(),
  groupId: pid.nullable(),
  payers: z.array(z.object({ id: pid, amount: paise })).max(MAX_PEOPLE, `Up to ${MAX_PEOPLE} people can pay for a bill`),
  participants: list.min(1, 'Choose at least one person'),
  method: z.enum(['equal', 'exact', 'percent', 'shares', 'items']),
  input: z.object({
    exact: amounts.optional(),
    fixed: list.optional(),
    manual: z.boolean().optional(),
    percent: z.record(pid, z.int().min(0).max(10000, 'A percentage cannot be over 100')).optional(),
    shares: z.record(pid, z.int('Shares must be whole numbers').min(0).max(1000, 'That is too many shares')).optional(),
    items: z.array(z.object({
      id: z.string().max(64), name: line(80, 'Use 80 letters or fewer'), price: paise, qty: z.int().min(1).max(999, 'That is too many of one item'),
      people: list, parts: amounts.optional(), fixed: list.optional(),
    })).max(100, 'Up to 100 items fit on one bill').optional(),
    extras: z.object({ tax: paise, tip: paise, service: paise, discount: paise }).optional(),
  }),
  shares: amounts,
  receiptId: pid.optional(),
  upiRef: line(64, 'That UPI reference is too long').optional(),
  payee: line(80, 'Use 80 letters or fewer').optional(),
});

const twice = (ids: string[]) => new Set(ids).size !== ids.length;

/**
 * Works the whole bill out again and refuses anything that does not add up.
 * Needs no database: who may be on the bill is checked later, inside the lock.
 */
export function checkBill(b: BillInput): BillInput {
  const day = Date.parse(b.date + 'T00:00:00Z');
  if (day < Date.UTC(2000, 0, 1) || day > Date.now() + 366 * 86_400_000) throw invalid('Check the date', 'date');

  if (twice(b.payers.map(p => p.id))) throw invalid('The same person is listed twice as a payer', 'payers');
  if (twice(b.participants)) throw invalid('The same person is listed twice', 'participants');
  // Someone who paid nothing is not a payer.
  const payers = b.payers.filter(p => p.amount > 0);
  if (!payers.length) throw invalid('Choose who paid', 'payers');
  const paid = sum(payers.map(p => p.amount));
  if (paid !== b.total) throw invalid(paid < b.total ? 'The amounts paid are less than the total' : 'The amounts paid are more than the total', 'payers');
  const everyone = new Set([...b.participants, ...payers.map(p => p.id)]);
  if (everyone.size < 2) throw invalid('Add at least one other person', 'participants');
  if (everyone.size > MAX_PEOPLE) throw invalid(`Up to ${MAX_PEOPLE} people can be on a bill`, 'participants');

  const known = new Set(b.participants);
  const { exact, fixed = [], percent, shares, items = [] } = b.input;
  const named = [...Object.keys({ ...exact, ...percent, ...shares }), ...fixed, ...items.flatMap(i => [...i.people, ...Object.keys(i.parts ?? {}), ...(i.fixed ?? [])])];
  if (named.some(p => !known.has(p))) throw invalid('The split names someone who is not sharing this bill', 'input');
  if (twice(fixed) || items.some(i => twice(i.people) || twice(i.fixed ?? []))) throw invalid('The split lists the same person twice', 'input');

  const split = computeSplit(b.method, b.total, b.participants, b.input);
  if (!split.ok || sumOf(split.shares) !== b.total) {
    throw invalid(split.problem === 'left' || split.problem === 'over' || !split.problem ? 'The shares do not add up to the total' : split.problem, 'shares');
  }
  const same = Object.keys(b.shares).length === b.participants.length && b.participants.every(p => b.shares[p] === split.shares[p]);
  if (!same) throw invalid('The shares do not match the split. Check them and save again', 'shares');

  return { ...b, payers, shares: split.shares, note: b.note || undefined, upiRef: b.upiRef || undefined, payee: b.payee || undefined };
}
