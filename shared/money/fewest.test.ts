import { expect, it } from 'vitest';
import { simplify } from './simplify';

let seed = 11;
const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };

/** The slow, certain answer: try every way to pay off the first person who still owes or is owed. */
function bruteForce(nets: number[]): number {
  const left = nets.filter(v => v !== 0);
  if (!left.length) return 0;
  const [first, ...rest] = left;
  let best = Infinity;
  for (let i = 0; i < rest.length; i++) {
    if (Math.sign(rest[i]) === Math.sign(first)) continue;
    const next = [...rest];
    next[i] += first;
    best = Math.min(best, 1 + bruteForce(next));
  }
  return best;
}

it('uses the fewest payments possible, checked against trying everything for 400 small groups', () => {
  for (let t = 0; t < 400; t++) {
    const n = 2 + rand(5);
    const v = Array.from({ length: n - 1 }, () => (rand(13) - 6) * 100);
    v.push(-v.reduce((a, b) => a + b, 0));
    const plan = simplify(Object.fromEntries(v.map((x, i) => ['p' + i, x])));
    expect(plan.length).toBe(bruteForce(v));
  }
});

it('matches the example in the product requirements', () => {
  const plan = simplify({ asha: -60000, bala: -40000, chitra: 40000, dev: 30000, esha: 30000 });
  const key = plan.map(p => `${p.from}>${p.to}:${p.amount}`).sort();
  expect(key).toEqual(['asha>dev:30000', 'asha>esha:30000', 'bala>chitra:40000']);
});
