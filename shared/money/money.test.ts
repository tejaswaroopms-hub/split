import { describe, expect, it } from 'vitest';
import { autoFill, changeShare, computeSplit, splitEqually, sum, sumOf } from './split';
import {
  allocate, balancesWith, billNets, buildLedger, openByBill, pairByScope, scopeNets, scopePairs, totals,
} from './ledger';
import { rearrange, simplify } from './simplify';
import { groupTyped, rupees, toPaise } from './format';
import { DIRECT, type Books, type LedgerBill, type LedgerPayment, type SplitMethod } from './types';

const ME = 'me';
type TestBill = LedgerBill & { total: number };

let clock = 0;
const bill = (over: Partial<TestBill>): TestBill => {
  const participants = over.participants ?? [ME, 'asha'];
  const total = over.total ?? 100000;
  return {
    id: 'b' + ++clock, total, groupId: null, payers: [{ id: ME, amount: total }], participants,
    shares: splitEqually(total, participants), status: 'active', disputedBy: [], createdAt: clock, ...over,
  };
};
const pay = (over: Partial<LedgerPayment>): LedgerPayment => ({
  id: 's' + ++clock, from: 'asha', to: ME, status: 'confirmed', allocations: [], createdAt: clock, ...over,
});
const books = (over: Partial<Books>): Books => ({ bills: [], payments: [], rearrangements: [], ...over });

// Repeatable random numbers, so a failure can be reproduced.
let seed = 7;
const rand = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor((seed / 2147483648) * n);
};

describe('splitting', () => {
  it('gives leftover paise to people in selection order', () => {
    expect(splitEqually(10000, ['a', 'b', 'c'])).toEqual({ a: 3334, b: 3333, c: 3333 });
  });
  it('treats an untouched person as 1 share (bug in the old app)', () => {
    const r = computeSplit('shares', 100000, ['a', 'b', 'c', 'd'], { shares: { a: 2 } });
    expect(r.shares).toEqual({ a: 40000, b: 20000, c: 20000, d: 20000 });
  });
  it('refuses exact amounts and percentages that do not add up', () => {
    expect(computeSplit('exact', 1000, ['a', 'b'], { exact: { a: 400, b: 500 } })).toMatchObject({ ok: false, left: 100 });
    expect(computeSplit('percent', 1000, ['a', 'b'], { percent: { a: 6000, b: 5000 } })).toMatchObject({ ok: false, left: -1000 });
  });
  it('spreads tax and discount by what each person ordered', () => {
    const items = [
      { id: '1', name: 'Paneer', price: 30000, qty: 1, people: ['a'] },
      { id: '2', name: 'Mocktail', price: 5000, qty: 2, people: ['a', 'b'] },
    ];
    const r = computeSplit('items', 44000, ['a', 'b'], { items, extras: { tax: 4000, tip: 0, service: 0, discount: 0 } });
    expect(r).toMatchObject({ ok: true, shares: { a: 38500, b: 5500 } });
  });
  it('always adds up to the total, for 5,000 random bills', () => {
    const methods: SplitMethod[] = ['equal', 'percent', 'shares', 'items'];
    for (let t = 0; t < 5000; t++) {
      const people = Array.from({ length: 1 + rand(9) }, (_, i) => 'p' + i);
      let total = 1 + rand(5_000_000);
      const method = methods[t % methods.length];
      const percent: Record<string, number> = {};
      let left = 10000;
      people.forEach((p, i) => { percent[p] = i === people.length - 1 ? left : rand(left + 1); left -= percent[p]; });
      const items = Array.from({ length: 1 + rand(5) }, (_, i) => ({
        id: String(i), name: 'x', price: 1 + rand(90000), qty: 1 + rand(3), people: people.filter((_, k) => k === 0 || rand(2)),
      }));
      const extras = { tax: rand(9000), tip: rand(5000), service: rand(5000), discount: 0 };
      if (method === 'items') total = sum(items.map(i => i.price * i.qty)) + extras.tax + extras.tip + extras.service;
      const shares = Object.fromEntries(people.map((p, i) => [p, i === 0 ? 1 : rand(4)]));
      const r = computeSplit(method, total, people, { percent, shares, items, extras });
      expect(r.ok).toBe(true);
      expect(sumOf(r.shares)).toBe(total);
      expect(Object.values(r.shares).every(v => v >= 0 && Number.isInteger(v))).toBe(true);
    }
  });
});

describe('changing one share (US-10 to US-12)', () => {
  const four = { a: 50000, b: 50000, c: 50000, d: 50000 };
  const order = ['a', 'b', 'c', 'd'];
  it('matches the ₹2,000 example in the user stories', () => {
    expect(changeShare(four, order, 'a', 20000)).toEqual({ a: 20000, b: 60000, c: 60000, d: 60000 });
  });
  it('takes an increase from the others and never goes below zero', () => {
    expect(changeShare(four, order, 'a', 80000)).toEqual({ a: 80000, b: 40000, c: 40000, d: 40000 });
    expect(changeShare({ a: 100, b: 0, c: 100 }, ['a', 'b', 'c'], 'a', 200)).toBeNull();
    expect(changeShare(four, order, 'a', 200001)).toBeNull();
  });
});

describe('balances', () => {
  it('matches the multiple payer example (US-04A)', () => {
    const b = bill({
      total: 300000, participants: ['a', 'b', 'c', 'd'], shares: splitEqually(300000, ['a', 'b', 'c', 'd']),
      payers: [{ id: 'a', amount: 180000 }, { id: 'b', amount: 120000 }],
    });
    expect(billNets(b)).toEqual({ a: 105000, b: 45000, c: -75000, d: -75000 });
    const nets = scopeNets(buildLedger(books({ bills: [b] })), DIRECT);
    expect(nets).toEqual({ a: 105000, b: 45000, c: -75000, d: -75000 });
  });
  it('does not double count when two people paid (bug in the old app)', () => {
    const people = [ME, 'b', 'c', 'd'];
    const b = bill({
      total: 300000, participants: people, shares: splitEqually(300000, people),
      payers: [{ id: ME, amount: 120000 }, { id: 'b', amount: 180000 }],
    });
    expect(totals(buildLedger(books({ bills: [b] })), ME)).toEqual({ owed: 45000, owe: 0, net: 45000 });
  });
  it('keeps direct and group balances apart (US-26A, US-38)', () => {
    const direct = bill({ total: 160000 });
    const trip = bill({ total: 100000, groupId: 'trip' });
    const s = pay({ allocations: [{ scope: 'trip', amount: 30000 }] });
    const l = buildLedger(books({ bills: [direct, trip], payments: [s] }));
    expect(pairByScope(l, ME, 'asha')).toEqual({ direct: 80000, trip: 20000 });
    expect(balancesWith(l, ME).asha).toBe(100000);
  });
  it('clears both directions when the combined balance is paid (bug in the old app)', () => {
    const direct = bill({ total: 20000 }); // Asha owes me 100
    const trip = bill({ total: 60000, groupId: 'trip', payers: [{ id: 'asha', amount: 60000 }] }); // I owe 300
    const before = pairByScope(buildLedger(books({ bills: [direct, trip] })), 'asha', ME);
    expect(before).toEqual({ direct: -10000, trip: 30000 });
    const s = pay({ from: ME, to: 'asha', allocations: allocate(20000, before) });
    expect(pairByScope(buildLedger(books({ bills: [direct, trip], payments: [s] })), ME, 'asha')).toEqual({});
  });
  it('leaves balances alone until a payment is confirmed', () => {
    const b = bill({});
    const s = pay({ status: 'pending', allocations: [{ scope: DIRECT, amount: 50000 }] });
    expect(totals(buildLedger(books({ bills: [b], payments: [s] })), ME).owed).toBe(50000);
    s.status = 'confirmed';
    expect(totals(buildLedger(books({ bills: [b], payments: [s] })), ME).owed).toBe(0);
  });
  it('shows an overpayment as money owed back', () => {
    const s = pay({ allocations: allocate(70000, { direct: 50000 }) });
    expect(totals(buildLedger(books({ bills: [bill({})], payments: [s] })), ME)).toEqual({ owed: 0, owe: 20000, net: -20000 });
  });
  it('sets aside only the part under question', () => {
    const people = [ME, 'asha', 'ravi'];
    const b = bill({ total: 90000, participants: people, shares: splitEqually(90000, people), disputedBy: ['ravi'] });
    expect(balancesWith(buildLedger(books({ bills: [b] })), ME)).toEqual({ asha: 30000 });
  });
  it('marks bills partly and fully settled, oldest first', () => {
    const first = bill({ total: 100000 });
    const second = bill({ total: 40000 });
    const s = pay({ allocations: [{ scope: DIRECT, amount: 60000 }] });
    const open = openByBill(buildLedger(books({ bills: [first, second], payments: [s] })));
    expect(open[first.id]).toEqual({ original: 50000, open: 0 });
    expect(open[second.id]).toEqual({ original: 20000, open: 10000 });
  });
});

describe('simplify', () => {
  const settles = (net: Record<string, number>, plan: { from: string; to: string; amount: number }[]) => {
    const left = { ...net };
    for (const t of plan) { left[t.from] += t.amount; left[t.to] -= t.amount; }
    return Object.values(left).every(v => v === 0);
  };
  it('finds 3 payments where the old app needed 4', () => {
    const net = { a: -60000, b: -40000, c: 40000, d: 30000, e: 30000 };
    const plan = simplify(net);
    expect(plan).toHaveLength(3);
    expect(settles(net, plan)).toBe(true);
  });
  it('settles 1,000 random groups exactly, including big ones', () => {
    for (let t = 0; t < 1000; t++) {
      const n = t % 100 === 0 ? 20 : 2 + rand(8);
      const net: Record<string, number> = {};
      let s = 0;
      for (let i = 0; i < n - 1; i++) { net['p' + i] = (rand(41) - 20) * 2500; s += net['p' + i]; }
      net.last = -s;
      const plan = simplify(net);
      expect(settles(net, plan)).toBe(true);
      expect(plan.every(p => p.amount > 0)).toBe(true);
      expect(plan.length).toBeLessThanOrEqual(Math.max(0, n - 1));
    }
  });
  it('changes who pays whom but nobody’s total', () => {
    const g = 'trip';
    const three = (id: string, payer: string, shares: Record<string, number>) =>
      bill({ id, groupId: g, total: sumOf(shares), participants: Object.keys(shares), shares, payers: [{ id: payer, amount: sumOf(shares) }] });
    const b = [three('x', 'b', { a: 50000 }), three('y', 'c', { b: 30000 }), three('z', 'a', { c: 10000 })];
    const before = buildLedger(books({ bills: b }));
    const plan = simplify(scopeNets(before, g));
    const after = buildLedger(books({ bills: b, rearrangements: [{ id: 'r', groupId: g, entries: rearrange(scopePairs(before, g), plan), createdAt: 1e9 }] }));
    expect(scopeNets(after, g)).toEqual(scopeNets(before, g));
    const key = (t: { from: string; to: string }) => t.from + t.to;
    expect(scopePairs(after, g).sort((p, q) => key(p) < key(q) ? -1 : 1)).toEqual(plan.sort((p, q) => key(p) < key(q) ? -1 : 1));
  });
});

describe('whole books', () => {
  it('every group always nets to zero, for 500 random histories', () => {
    for (let t = 0; t < 500; t++) {
      const people = [ME, 'a', 'b', 'c', 'd'];
      const bs = Array.from({ length: 1 + rand(6) }, () => {
        const total = 100 + rand(900000);
        const who = people.filter((_, i) => i === 0 || rand(2));
        const first = rand(total);
        return bill({ total, participants: who, shares: splitEqually(total, who), groupId: rand(2) ? 'g' : null, payers: [{ id: ME, amount: first }, { id: 'a', amount: total - first }] });
      });
      const ledger = buildLedger(books({ bills: bs }));
      for (const s of ['g', DIRECT]) expect(sum(Object.values(scopeNets(ledger, s)))).toBe(0);
      const open = openByBill(ledger);
      for (const o of Object.values(open)) { expect(o.open).toBeGreaterThanOrEqual(0); expect(o.open).toBeLessThanOrEqual(o.original); }
    }
  });
});

describe('amounts and dates', () => {
  it('reads and writes rupees without decimal errors', () => {
    expect(toPaise('1,23,456.50')).toBe(12345650);
    expect(toPaise('0.29')).toBe(29);
    expect(toPaise('19.99')).toBe(1999);
    expect(toPaise('abc')).toBe(0);
    expect(rupees(12345650)).toBe('₹1,23,456.50');
    expect(rupees(235000)).toBe('₹2,350');
    expect(groupTyped('123456.')).toBe('1,23,456.');
  });
});

describe('amounts that fill themselves in', () => {
  it('shares what is left after a typed amount', () => {
    expect(autoFill(200000, ['a', 'b', 'c', 'd'], { a: 20000 }, ['a']).values).toEqual({ a: 20000, b: 60000, c: 60000, d: 60000 });
  });
  it('lets the oldest typed amount give way when all are typed', () => {
    const r = autoFill(1000, ['a', 'b'], { a: 700, b: 400 }, ['a', 'b']);
    expect(r.values).toEqual({ a: 600, b: 400 });
    expect(r.fixed).toEqual(['b']);
  });
  it('says when typed amounts are more than the total', () => {
    expect(autoFill(1000, ['a', 'b', 'c'], { a: 700, b: 400 }, ['a', 'b']).over).toBe(100);
    expect(computeSplit('exact', 1000, ['a', 'b', 'c'], { exact: { a: 700, b: 400 }, fixed: ['a', 'b'] }).ok).toBe(false);
  });
  it('never loses a paisa', () => {
    for (let total = 1; total < 400; total++) {
      const v = autoFill(total, ['a', 'b', 'c'], { b: 1 }, ['b']).values;
      expect(v.a + v.b + v.c).toBe(total);
    }
  });
  it('fills percentages to 100', () => {
    const r = computeSplit('percent', 10001, ['a', 'b', 'c'], { percent: { a: 5000 }, fixed: ['a'] });
    expect(r.ok).toBe(true);
    expect(r.shares.a + r.shares.b + r.shares.c).toBe(10001);
  });
  it('splits one item by custom amounts', () => {
    const r = computeSplit('items', 1000, ['a', 'b'], { items: [{ id: 'i', name: 'Pizza', price: 1000, qty: 1, people: ['a', 'b'], parts: { a: 300 }, fixed: ['a'] }] });
    expect(r.shares).toEqual({ a: 300, b: 700 });
  });
  it('sets aside each person who disputes, and the rest still adds up to zero', () => {
    const people = ['a', 'b', 'c', 'd'];
    const b = bill({ total: 40000, participants: people, shares: splitEqually(40000, people), payers: [{ id: 'a', amount: 40000 }], disputedBy: ['b', 'c'] });
    expect(scopeNets(buildLedger(books({ bills: [b] })), DIRECT)).toEqual({ a: 10000, d: -10000 });
  });
});
