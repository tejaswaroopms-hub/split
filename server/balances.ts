import { buildLedger, scopePairs, type Transfer } from '../shared/money/ledger';
import { DIRECT, type Books, type LedgerBill, type LedgerPayment } from '../shared/money/types';
import type { Db, Row } from './db';

/**
 * Loads the records that decide balances in one scope and runs the shared money rules over them.
 * This is the only place the server works out a balance.
 */
export async function loadBooks(db: Db, scope: string, people?: string[]): Promise<Books> {
  const direct = scope === DIRECT;
  const some = people ?? null;
  const bills = await db.q(
    `select b.id, b.group_id, b.status, b.created_at,
       (select coalesce(json_agg(json_build_object('id', p.person_id, 'amount', p.amount) order by p.position), '[]') from bill_payers p where p.bill_id = b.id) payers,
       (select coalesce(json_agg(json_build_object('id', s.person_id, 'amount', s.amount) order by s.position), '[]') from bill_shares s where s.bill_id = b.id) shares,
       (select coalesce(json_agg(d.by_person), '[]') from disputes d where d.bill_id = b.id and d.state = 'open' and d.kind = 'dispute') disputed
     from bills b
     where b.status = 'active' and ${direct ? 'b.group_id is null' : 'b.group_id = $1'}
       ${direct ? `and ($1::uuid[] is null or exists (select 1 from bill_shares s where s.bill_id = b.id and s.person_id = any($1)) or exists (select 1 from bill_payers p where p.bill_id = b.id and p.person_id = any($1)))` : ''}
     order by b.created_at, b.id`,
    [direct ? some : scope],
  );
  const payments = await db.q(
    `select p.id, p.from_person, p.to_person, p.status, p.created_at, t.amount
     from payments p join payment_parts t on t.payment_id = p.id
     where t.scope = $1 and p.status = 'confirmed' and ($2::uuid[] is null or p.from_person = any($2) or p.to_person = any($2))
     order by p.created_at, p.id`,
    [scope, some],
  );
  const plans = direct ? [] : await db.q('select id, group_id, entries, applied_at from simplify_plans where group_id = $1 and undone_at is null', [scope]);
  return {
    bills: bills.map((b: Row): LedgerBill => ({
      id: b.id, groupId: b.group_id, status: b.status, payers: b.payers, disputedBy: b.disputed,
      participants: b.shares.map((s: { id: string }) => s.id),
      shares: Object.fromEntries(b.shares.map((s: { id: string; amount: number }) => [s.id, s.amount])),
      createdAt: +b.created_at,
    })),
    payments: payments.map((p: Row): LedgerPayment => ({
      id: p.id, from: p.from_person, to: p.to_person, status: p.status, allocations: [{ scope, amount: p.amount }], createdAt: +p.created_at,
    })),
    rearrangements: plans.map((r: Row) => ({ id: r.id, groupId: r.group_id, entries: r.entries, createdAt: +r.applied_at })),
  };
}

/** Who owes whom in one scope, worked out from the bills. With `people`, only pairs where both are listed. */
export async function workOut(db: Db, scope: string, people?: string[]): Promise<Transfer[]> {
  const pairs = scopePairs(buildLedger(await loadBooks(db, scope, people)), scope);
  if (!people) return pairs;
  const set = new Set(people);
  return pairs.filter(t => set.has(t.from) && set.has(t.to));
}

/** Replaces the saved balances of a scope. Call only while holding its lock (change() does this). */
export async function refreshBalances(db: Db, scope: string, people?: string[]) {
  const now = await workOut(db, scope, people);
  if (people) await db.q('delete from balances where scope = $1 and a = any($2) and b = any($2)', [scope, people]);
  else await db.q('delete from balances where scope = $1', [scope]);
  if (!now.length) return;
  const rows = now.map(t => (t.from < t.to ? { a: t.from, b: t.to, amount: t.amount } : { a: t.to, b: t.from, amount: -t.amount }));
  await db.q('insert into balances (scope, a, b, amount) select $1, * from unnest($2::uuid[], $3::uuid[], $4::bigint[])', [scope, rows.map(r => r.a), rows.map(r => r.b), rows.map(r => r.amount)]);
}

/** Every scope where the saved balances differ from the bills. The nightly check expects an empty list. */
export async function findMismatches(db: Db): Promise<string[]> {
  const wrong: string[] = [];
  const scopes = [DIRECT, ...(await db.q('select id from groups')).map(g => g.id as string)];
  const key = (t: Transfer) => `${t.from}>${t.to}:${t.amount}`;
  for (const scope of scopes) {
    const real = (await workOut(db, scope)).map(key).sort().join();
    const saved = (await savedPairs(db, scope)).map(key).sort().join();
    if (real !== saved) wrong.push(scope);
  }
  return wrong;
}

export async function savedPairs(db: Db, scope: string): Promise<Transfer[]> {
  const rows = await db.q('select a, b, amount from balances where scope = $1', [scope]);
  return rows.map(r => (r.amount > 0 ? { from: r.a, to: r.b, amount: r.amount } : { from: r.b, to: r.a, amount: -r.amount }));
}
