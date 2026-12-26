import type { Extras, Id, LineItem, Paise, SplitInput, SplitMethod } from './types';

export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const sumOf = (record: Record<Id, number>) => sum(Object.values(record));

/**
 * Divide `total` by weight. Leftover paise go one each, in the order people were
 * selected, to people with a weight. The result always adds up to `total`.
 */
export function byWeight(total: Paise, people: Id[], weight: (id: Id) => number): Record<Id, Paise> {
  const weights = people.map(id => Math.max(0, weight(id)));
  const all = sum(weights);
  const out: Record<Id, Paise> = {};
  if (all <= 0) {
    people.forEach(id => (out[id] = 0));
    return out;
  }
  people.forEach((id, i) => (out[id] = Math.floor((total * weights[i]) / all)));
  let left = total - sumOf(out);
  for (let i = 0; left > 0; i = (i + 1) % people.length) {
    if (weights[i] > 0) {
      out[people[i]] += 1;
      left -= 1;
    }
  }
  return out;
}

export const splitEqually = (total: Paise, people: Id[]) => byWeight(total, people, () => 1);

/**
 * Keep the typed amounts and share the rest equally between everyone else, so the
 * total always adds up. If every amount was typed, the oldest one gives way.
 */
export function autoFill(total: number, people: Id[], typed: Record<Id, number> = {}, fixed: Id[] = []) {
  let kept = fixed.filter(id => people.includes(id));
  if (kept.length === people.length) kept = kept.slice(1);
  const free = people.filter(id => !kept.includes(id));
  const left = total - sum(kept.map(id => typed[id] ?? 0));
  const rest = splitEqually(Math.max(0, left), free);
  const values = Object.fromEntries(people.map(id => [id, kept.includes(id) ? typed[id] ?? 0 : rest[id]]));
  return { values, fixed: kept, over: left < 0 ? -left : 0 };
}
/** Typing an amount pins it, newest last. */
export const pin = (fixed: Id[] = [], id: Id) => [...fixed.filter(x => x !== id), id];

export const NO_EXTRAS: Extras = { tax: 0, tip: 0, service: 0, discount: 0 };
export const itemsSubtotal = (items: LineItem[]) => sum(items.map(i => i.price * i.qty));
export const itemsTotal = (items: LineItem[], x: Extras = NO_EXTRAS) =>
  itemsSubtotal(items) + x.tax + x.tip + x.service - x.discount;

export interface SplitResult {
  shares: Record<Id, Paise>;
  ok: boolean;
  /** Paise (or hundredths of a percent) still to assign. Negative means too much. */
  left: number;
  problem?: string;
  /** People who got an extra paisa from rounding. */
  rounded: Id[];
}

export function computeSplit(method: SplitMethod, total: Paise, people: Id[], input: SplitInput): SplitResult {
  const zero = Object.fromEntries(people.map(id => [id, 0]));
  if (people.length === 0) return { shares: zero, ok: false, left: total, problem: 'Choose at least one person', rounded: [] };
  if (total <= 0) return { shares: zero, ok: false, left: 0, problem: 'Enter an amount', rounded: [] };

  if (method === 'equal') {
    const shares = splitEqually(total, people);
    const base = Math.floor(total / people.length);
    return { shares, ok: true, left: 0, rounded: people.filter(id => shares[id] > base) };
  }

  if (method === 'exact') {
    const shares = input.fixed && !input.manual
      ? autoFill(total, people, input.exact, input.fixed).values
      : Object.fromEntries(people.map(id => [id, input.exact?.[id] ?? 0]));
    const left = total - sumOf(shares);
    return { shares, ok: left === 0, left, rounded: [], problem: left === 0 ? undefined : left > 0 ? 'left' : 'over' };
  }

  if (method === 'percent') {
    const auto = input.fixed && !input.manual ? autoFill(10000, people, input.percent, input.fixed).values : input.percent;
    const pct = (id: Id) => auto?.[id] ?? 0;
    const left = 10000 - sum(people.map(pct));
    // While incomplete, preview each person's own percentage rather than stretching it to 100%.
    const shares =
      left === 0
        ? byWeight(total, people, pct)
        : Object.fromEntries(people.map(id => [id, Math.floor((total * pct(id)) / 10000)]));
    const rounded = left === 0 ? people.filter(id => shares[id] > Math.floor((total * pct(id)) / 10000)) : [];
    return { shares, ok: left === 0, left, rounded, problem: left === 0 ? undefined : left > 0 ? 'left' : 'over' };
  }

  if (method === 'shares') {
    const n = (id: Id) => input.shares?.[id] ?? 1;
    const all = sum(people.map(n));
    const shares = byWeight(total, people, n);
    return {
      shares,
      ok: all > 0,
      left: 0,
      problem: all > 0 ? undefined : 'Give at least one person a share',
      rounded: all > 0 ? people.filter(id => shares[id] > Math.floor((total * n(id)) / all)) : [],
    };
  }

  const items = input.items ?? [];
  const extras = input.extras ?? NO_EXTRAS;
  if (items.length === 0) return { shares: zero, ok: false, left: total, problem: 'Add the first item', rounded: [] };
  if (items.some(i => i.people.length === 0))
    return { shares: zero, ok: false, left: 0, problem: 'Choose who had each item', rounded: [] };
  const food: Record<Id, Paise> = { ...zero };
  for (const item of items) {
    const cost = item.price * item.qty;
    const own = item.parts && autoFill(cost, item.people, item.parts, item.fixed);
    if (own?.over) return { shares: zero, ok: false, left: 0, problem: `${item.name}: amounts are more than its price`, rounded: [] };
    const part = own ? own.values : splitEqually(cost, item.people);
    for (const id of item.people) food[id] = (food[id] ?? 0) + part[id];
  }
  const billed = itemsTotal(items, extras);
  const left = total - billed;
  if (billed <= 0) return { shares: zero, ok: false, left, problem: 'Discount is more than the items', rounded: [] };
  // Tax, tip, service and discount follow what each person ordered.
  const shares = byWeight(billed, people, id => food[id]);
  return { shares, ok: left === 0, left, rounded: [], problem: left === 0 ? undefined : left > 0 ? 'left' : 'over' };
}

/**
 * Change one person's share and spread the difference equally over the others,
 * so the total never moves. Returns null when someone would go below zero.
 */
export function changeShare(shares: Record<Id, Paise>, order: Id[], who: Id, next: Paise): Record<Id, Paise> | null {
  const total = sumOf(shares);
  const others = order.filter(id => id !== who);
  if (next < 0 || next > total) return null;
  const difference = shares[who] - next;
  if (difference === 0) return { ...shares };
  if (others.length === 0) return null;
  const part = splitEqually(Math.abs(difference), others);
  const out: Record<Id, Paise> = { ...shares, [who]: next };
  for (const id of others) {
    out[id] = shares[id] + (difference > 0 ? part[id] : -part[id]);
    if (out[id] < 0) return null;
  }
  return out;
}
