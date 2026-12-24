import { DIRECT, type Allocation, type Books, type LedgerBill, type Id, type Paise } from './types';
import { sum } from './split';

/** One line in the books: `from` owes `to`, inside one scope (a group, or "direct"). */
export interface Entry {
  scope: string;
  from: Id;
  to: Id;
  amount: Paise;
  kind: 'bill' | 'payment' | 'simplify';
  id: Id;
  at: number;
}

export interface Transfer {
  from: Id;
  to: Id;
  amount: Paise;
}

/** Everyone's result on one bill: what they paid minus their share. Always adds up to 0. */
export function billNets(bill: Pick<LedgerBill, 'payers' | 'shares'>): Record<Id, Paise> {
  const net: Record<Id, Paise> = {};
  for (const [id, share] of Object.entries(bill.shares)) net[id] = (net[id] ?? 0) - share;
  for (const p of bill.payers) net[p.id] = (net[p.id] ?? 0) + p.amount;
  return net;
}

/** Match people who owe with people who are owed, in a fixed order. */
export function matchUp(net: Record<Id, Paise>, order = Object.keys(net)): Transfer[] {
  const owe = order.filter(id => net[id] < 0).map(id => ({ id, left: -net[id] }));
  const get = order.filter(id => net[id] > 0).map(id => ({ id, left: net[id] }));
  const out: Transfer[] = [];
  let i = 0;
  let j = 0;
  while (i < owe.length && j < get.length) {
    const amount = Math.min(owe[i].left, get[j].left);
    out.push({ from: owe[i].id, to: get[j].id, amount });
    owe[i].left -= amount;
    get[j].left -= amount;
    if (owe[i].left === 0) i++;
    if (get[j].left === 0) j++;
  }
  return out;
}

export const scopeOf = (bill: Pick<LedgerBill, 'groupId'>) => bill.groupId ?? DIRECT;

export const billTransfers = (bill: LedgerBill): Transfer[] => {
  const net = billNets(bill);
  const order = [...new Set([...bill.participants, ...bill.payers.map(p => p.id)])];
  return matchUp(net, order);
};

/** Parts of a bill that are set aside: anything owed by or to a person disputing it. */
export const isDisputed = (bill: Pick<LedgerBill, 'disputedBy'>, t: Transfer) => bill.disputedBy.includes(t.from) || bill.disputedBy.includes(t.to);

/** The single source for every balance in the app. */
export function buildLedger(books: Books): Entry[] {
  const out: Entry[] = [];
  for (const bill of books.bills) {
    if (bill.status !== 'active') continue;
    for (const t of billTransfers(bill)) {
      if (isDisputed(bill, t)) continue;
      out.push({ ...t, scope: scopeOf(bill), kind: 'bill', id: bill.id, at: bill.createdAt });
    }
  }
  for (const s of books.payments) {
    if (s.status !== 'confirmed') continue;
    for (const a of s.allocations) {
      if (a.amount === 0) continue;
      // Paying someone means they now owe you that much less, or that much back.
      const t = a.amount > 0 ? { from: s.to, to: s.from } : { from: s.from, to: s.to };
      out.push({ ...t, amount: Math.abs(a.amount), scope: a.scope, kind: 'payment', id: s.id, at: s.createdAt });
    }
  }
  for (const r of books.rearrangements) {
    if (r.undone) continue;
    for (const e of r.entries) out.push({ ...e, scope: r.groupId, kind: 'simplify', id: r.id, at: r.createdAt });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** What `other` owes `me` (negative: I owe them), per scope. Zero scopes are left out. */
export function pairByScope(ledger: Entry[], me: Id, other: Id): Record<string, Paise> {
  const out: Record<string, Paise> = {};
  for (const e of ledger) {
    if (e.from === other && e.to === me) out[e.scope] = (out[e.scope] ?? 0) + e.amount;
    else if (e.from === me && e.to === other) out[e.scope] = (out[e.scope] ?? 0) - e.amount;
  }
  for (const k of Object.keys(out)) if (out[k] === 0) delete out[k];
  return out;
}

/** Combined balance of `me` with each other person across every scope. */
export function balancesWith(ledger: Entry[], me: Id, scope?: string): Record<Id, Paise> {
  const out: Record<Id, Paise> = {};
  for (const e of ledger) {
    if (scope && e.scope !== scope) continue;
    if (e.to === me) out[e.from] = (out[e.from] ?? 0) + e.amount;
    else if (e.from === me) out[e.to] = (out[e.to] ?? 0) - e.amount;
  }
  return out;
}

/** Each member's net result inside one scope. Positive means they should receive. */
export function scopeNets(ledger: Entry[], scope: string): Record<Id, Paise> {
  const out: Record<Id, Paise> = {};
  for (const e of ledger) {
    if (e.scope !== scope) continue;
    out[e.to] = (out[e.to] ?? 0) + e.amount;
    out[e.from] = (out[e.from] ?? 0) - e.amount;
  }
  return out;
}

/** Who owes whom inside one scope, after netting each pair. */
export function scopePairs(ledger: Entry[], scope: string): Transfer[] {
  const net = new Map<string, Paise>();
  for (const e of ledger) {
    if (e.scope !== scope) continue;
    const flip = e.from > e.to;
    const key = flip ? `${e.to}|${e.from}` : `${e.from}|${e.to}`;
    net.set(key, (net.get(key) ?? 0) + (flip ? -e.amount : e.amount));
  }
  return [...net]
    .filter(([, v]) => v !== 0)
    .map(([k, v]) => {
      const [a, b] = k.split('|');
      return v > 0 ? { from: a, to: b, amount: v } : { from: b, to: a, amount: -v };
    });
}

export interface Totals {
  owed: Paise;
  owe: Paise;
  net: Paise;
}

/** Home totals: add up people, not bills, so nothing is counted twice. */
export function totals(ledger: Entry[], me: Id): Totals {
  const values = Object.values(balancesWith(ledger, me));
  const owed = sum(values.filter(v => v > 0));
  const owe = sum(values.filter(v => v < 0).map(v => -v));
  return { owed, owe, net: owed - owe };
}

/**
 * How much of each bill is still open. Payments, opposite debts and Simplify use up
 * the oldest open debts between the same two people in the same scope first.
 */
export function openByBill(ledger: Entry[]): Record<Id, { original: Paise; open: Paise }> {
  const out: Record<Id, { original: Paise; open: Paise }> = {};
  const queues = new Map<string, { from: Id; entry: Entry; left: Paise }[]>();
  for (const entry of ledger) {
    if (entry.kind === 'bill') {
      const o = (out[entry.id] ??= { original: 0, open: 0 });
      o.original += entry.amount;
    }
    const key = entry.scope + '|' + [entry.from, entry.to].sort().join('|');
    const queue = queues.get(key) ?? [];
    queues.set(key, queue);
    let left = entry.amount;
    while (left > 0 && queue.length && queue[0].from !== entry.from) {
      const used = Math.min(left, queue[0].left);
      queue[0].left -= used;
      left -= used;
      if (queue[0].left === 0) queue.shift();
    }
    if (left > 0) queue.push({ from: entry.from, entry, left });
  }
  for (const queue of queues.values())
    for (const q of queue) if (q.entry.kind === 'bill') out[q.entry.id].open += q.left;
  return out;
}

/**
 * Spread a payment over balances. `owes` is what the payer owes the receiver per scope
 * (negative when the receiver owes the payer). Opposite balances are cleared first, so
 * paying the combined amount brings every scope to exactly zero.
 */
export function allocate(amount: Paise, owes: Record<string, Paise>, scopes = Object.keys(owes)): Allocation[] {
  const out: Allocation[] = [];
  const net = sum(scopes.map(s => owes[s] ?? 0));
  const positive = scopes.filter(s => (owes[s] ?? 0) > 0);
  const negative = scopes.filter(s => (owes[s] ?? 0) < 0);
  let left = amount;
  if (negative.length && amount === net) {
    for (const s of negative) {
      out.push({ scope: s, amount: owes[s] });
      left -= owes[s];
    }
  }
  for (const s of positive) {
    const part = Math.min(left, owes[s]);
    if (part > 0) out.push({ scope: s, amount: part });
    left -= part;
  }
  if (left > 0) {
    const target = out.find(a => a.amount > 0) ?? { scope: scopes[0] ?? DIRECT, amount: 0 };
    if (!out.includes(target)) out.push(target);
    target.amount += left;
  }
  return out;
}
