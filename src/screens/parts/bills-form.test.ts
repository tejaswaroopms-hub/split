import { expect, test } from 'vitest';
import { computeSplit, sumOf } from '../../../shared/money/split';
import { blank, fromBill, moveTo, setPayers, spread, toInput, typePaid, typeShare, work, type Form } from './bills-form';
import { planOf } from './bills-pay';

const four = { a: 50000, b: 50000, c: 50000, d: 50000 };
const ids = Object.keys(four);

test('one share drops to ₹200 and the others become ₹600', () => {
  expect(spread(four, 200000, ids, { d: 20000 }, ['d'])).toEqual({ a: 60000, b: 60000, c: 60000, d: 20000 });
});
test('unequal saved shares keep their difference when one or the total changes', () => {
  expect(spread({ a: 10000, b: 30000, c: 60000 }, 100000, ['a', 'b', 'c'], { a: 16000 }, ['a'])).toEqual({ a: 16000, b: 27000, c: 57000 });
  expect(spread({ a: 10000, b: 30000, c: 60000 }, 130000, ['a', 'b', 'c'], {}, [])).toEqual({ a: 20000, b: 40000, c: 70000 });
  expect(spread({ a: 10000, b: 30000, c: 60000 }, 70000, ['a', 'b', 'c'], {}, [])).toEqual({ a: 0, b: 20000, c: 50000 });
  expect(spread({ a: 0, b: 30000, c: 60000 }, 60000, ['a', 'b', 'c'], {}, [])).toBeNull();
  // Someone leaves: their part goes to the rest. Someone new starts at nothing.
  expect(spread({ a: 10000, b: 30000, c: 60000 }, 100000, ['a', 'b'], {}, [])).toEqual({ a: 40000, b: 60000 });
});

/** The same small random numbers every time. */
let seed = 7;
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
test('whatever is typed, a form that may be saved always adds up the way the server checks it', () => {
  let ready = 0;
  for (let i = 0; i < 3000; i++) {
    let f: Form = { ...blank('p0'), title: 'x', total: 1 + random(900000), people: Array.from({ length: 2 + random(6) }, (_, n) => 'p' + n) };
    if (random(2)) { const s = work(f, 'p0'); f = fromBill({ ...toInput(f, s), method: 'exact' }); if (random(2)) f = { ...f, total: 1 + random(900000) }; }
    for (let k = random(4); k > 0; k--) f = typeShare(f, work(f, 'p0').shares, 'p' + random(f.people.length), random(f.total));
    if (random(3) === 0) { f = setPayers(f, ['p0', 'p1']); f = typePaid(f, work(f, 'p0').payers, 'p1', random(f.total)); }
    const s = work(f, 'p0');
    if (s.missing) continue;
    ready++;
    const b = toInput(f, s);
    expect(sumOf(b.shares)).toBe(b.total);
    expect(b.payers.reduce((n, p) => n + p.amount, 0)).toBe(b.total);
    expect(Math.min(...Object.values(b.shares))).toBeGreaterThanOrEqual(0);
    expect(computeSplit(b.method, b.total, b.participants, b.input)).toMatchObject({ ok: true, shares: b.shares });
  }
  expect(ready).toBeGreaterThan(1500);
});
test('a direct bill needs you on it, a group bill does not', () => {
  const f = { ...blank('me'), title: 'x', total: 100, people: ['a', 'b'], payers: ['a'] };
  expect(work(f, 'me').at).toBe('people');
  const g = { id: 'g', members: [{ id: 'a', status: 'active' }, { id: 'b', status: 'invited' }, { id: 'c', status: 'left' }] } as never;
  const moved = moveTo(f, g, 'me');
  expect(moved.people).toEqual(['a', 'b']);
  expect(work(moved, 'me').missing).toBeUndefined();
});
test('settling balances that go both ways clears them all with one payment', () => {
  const o = { me: 'me', who: 'x', name: 'Asha', open: { direct: -30000, goa: 80000 }, scopes: ['direct', 'goa'], typed: null };
  const p = planOf({ ...o, amount: 50000 });
  expect(p).toMatchObject({ from: 'me', to: 'x', due: 50000, problem: undefined });
  expect(p.parts).toEqual(expect.arrayContaining([{ scope: 'direct', amount: -30000 }, { scope: 'goa', amount: 80000 }]));
  expect(planOf({ ...o, amount: 50001 }).problem).toBe('You owe only ₹500 here');
  expect(planOf({ ...o, open: { direct: -100, goa: 100 }, amount: 0 }).problem).toContain('cancel each other out');
});
