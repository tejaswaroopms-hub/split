import type { Payment, PaymentInput, Snapshot } from '../../../shared/api';
import { rupees } from '../../../shared/money/format';
import { allocate } from '../../../shared/money/ledger';
import { sum } from '../../../shared/money/split';
import type { Allocation, Id, Paise } from '../../../shared/money/types';

/** Sums for Settle up. Above zero always means the first person owes the second. */
type Owes = Record<string, Paise>;
const add = (o: Owes, scope: string, v: Paise) => { o[scope] = sum([o[scope] ?? 0, v]); };
const part = (p: Payment, payer: Id, scope: string) => (p.from === payer ? 1 : -1) * (p.allocations.find(a => a.scope === scope)?.amount ?? 0);

/** What `me` owes `who` in each place, straight from the saved balances. */
export function owedNow(s: Snapshot, me: Id, who: Id): Owes {
  const out: Owes = {};
  for (const b of s.balances) if (b.from === me && b.to === who) add(out, b.scope, b.amount); else if (b.from === who && b.to === me) add(out, b.scope, -b.amount);
  return out;
}
/** In every place together. */
export const owedInAll = (s: Snapshot, me: Id, who: Id): Paise => sum(Object.values(owedNow(s, me, who)));
export const waitingBetween = (s: Snapshot, who: Id, but?: Id) => s.pending.filter(p => p.id !== but && (p.from === who || p.to === who));

/** What can still be recorded: payments that wait are taken off first. `fix` is a payment being corrected, so it is put back. */
export function openTo(s: Snapshot, me: Id, who: Id, fix?: Payment): Owes {
  const owes = owedNow(s, me, who);
  if (fix?.status === 'confirmed') for (const a of fix.allocations) add(owes, a.scope, part(fix, me, a.scope));
  for (const scope of Object.keys(owes)) {
    const taken = waitingBetween(s, who, fix?.id).map(p => part(p, me, scope));
    owes[scope] = owes[scope] > 0 ? Math.max(0, sum([owes[scope], ...taken.filter(t => t > 0).map(t => -t)])) : Math.min(0, sum([owes[scope], ...taken.filter(t => t < 0).map(t => -t)]));
  }
  // Correcting to the same amount or less is always allowed, even when the balance has moved since.
  if (fix) for (const a of fix.allocations) { const v = part(fix, me, a.scope); owes[a.scope] = v > 0 ? Math.max(v, owes[a.scope] ?? 0) : Math.min(v, owes[a.scope] ?? 0); }
  return owes;
}

export interface Plan {
  from: Id; to: Id;
  /** The most that can be recorded for the chosen balances. */
  due: Paise;
  /** What the payer owes the receiver, in each chosen place. */
  owes: Owes;
  parts: Allocation[];
  /** Places whose part can be typed: several are open and this pays only some of it. */
  free: string[];
  /** Still to place, when parts were typed. */
  left: Paise;
  problem?: string;
}
export function planOf(o: { me: Id; who: Id; open: Owes; scopes: string[]; amount: Paise; typed: Owes | null; name: string; payer?: Id }): Plan {
  const net = sum(o.scopes.map(s => o.open[s] ?? 0));
  const from = o.payer ?? (net >= 0 ? o.me : o.who);
  const to = from === o.me ? o.who : o.me;
  const owes = Object.fromEntries(o.scopes.map(s => [s, (from === o.me ? 1 : -1) * (o.open[s] ?? 0) || 0]));
  const due = Math.max(0, sum(Object.values(owes)));
  const free = o.scopes.filter(s => owes[s] > 0);
  const some = free.length > 1 && o.amount > 0 && o.amount < due;
  const parts = !o.amount || o.amount > due ? [] : some && o.typed ? free.map(scope => ({ scope, amount: o.typed![scope] ?? 0 })).filter(a => a.amount > 0) : allocate(o.amount, owes);
  const left = parts.length || (some && o.typed) ? o.amount - sum(parts.map(a => a.amount)) : 0;
  const owe = (id: Id) => (id === o.me ? 'You owe' : `${o.name} owes`);
  const problem = !o.scopes.length ? 'Choose what this payment is for'
    : !due ? (net === 0 && o.scopes.some(s => o.open[s]) ? 'These cancel each other out. Choose only one' : `${owe(from)} nothing here. Choose another balance`)
      : !o.amount ? 'Enter the amount'
        : o.amount > due ? `${owe(from)} only ${rupees(due)} here`
          : left > 0 ? `${rupees(left)} still to place` : left < 0 ? `${rupees(left)} too much placed`
            : parts.some(a => a.amount > 0 && a.amount > owes[a.scope]) ? 'One part is more than what is owed there' : undefined;
  return { from, to, due, owes, parts, free: some ? free : [], left, problem };
}

export const samePayment = (a: Payment, b: PaymentInput) =>
  a.amount === b.amount && a.method === b.method && a.date === b.date && (a.note ?? '') === (b.note ?? '') && a.receiptId === b.receiptId &&
  JSON.stringify(a.allocations.map(x => [x.scope, x.amount]).sort()) === JSON.stringify(b.allocations.map(x => [x.scope, x.amount]).sort());
