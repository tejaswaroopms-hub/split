import type { Id, Paise } from './types';
import { matchUp, type Transfer } from './ledger';

/** Above this many open balances the exact search gets slow, so we match greedily. */
export const EXACT_LIMIT = 15;

/**
 * Fewest payments that settle everyone. Plain arithmetic, no AI.
 *
 * Every set of people whose balances add up to zero can settle among themselves with
 * one payment fewer than its size. So we find the most such sets (checking every
 * combination) and settle inside each one.
 */
export function simplify(net: Record<Id, Paise>): Transfer[] {
  const people = Object.entries(net)
    .filter(([, v]) => v !== 0)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const n = people.length;
  if (n === 0) return [];
  if (n > EXACT_LIMIT) {
    const bySize = [...people].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).map(([id]) => id);
    return matchUp(net, bySize);
  }

  const size = 1 << n;
  const total = new Float64Array(size);
  const best = new Int8Array(size);
  const last = new Int8Array(size).fill(-1);
  for (let set = 1; set < size; set++) {
    const top = 31 - Math.clz32(set);
    total[set] = total[set ^ (1 << top)] + people[top][1];
    let most = -1;
    for (let i = 0; i < n; i++) {
      if (!((set >> i) & 1)) continue;
      const without = best[set ^ (1 << i)];
      if (without > most) {
        most = without;
        last[set] = i;
      }
    }
    best[set] = most + (total[set] === 0 ? 1 : 0);
  }

  const out: Transfer[] = [];
  let set = size - 1;
  let current: Record<Id, Paise> = {};
  while (set) {
    if (total[set] === 0 && Object.keys(current).length) {
      out.push(...matchUp(current));
      current = {};
    }
    const i = last[set];
    current[people[i][0]] = people[i][1];
    set ^= 1 << i;
  }
  out.push(...matchUp(current));
  return out;
}

/** Ledger lines that replace today's debts with the simpler plan. Nobody's total changes. */
export const rearrange = (now: Transfer[], plan: Transfer[]): Transfer[] => [
  ...now.map(t => ({ from: t.to, to: t.from, amount: t.amount })),
  ...plan,
];
