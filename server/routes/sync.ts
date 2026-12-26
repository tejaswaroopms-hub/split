import type { Changes, Snapshot } from '../../shared/api';
import { billTransfers, isDisputed } from '../../shared/money/ledger';
import { sum } from '../../shared/money/split';
import { DIRECT } from '../../shared/money/types';
import { toActivityItem } from '../activityItem';
import { db } from '../db';
import { invalid } from '../errors';
import { forEyes, BILLS_I_SEE, readBills, readGroups, readPayments } from '../read';
import { get, type Route } from '../router';
import { loadMe } from '../session';
import { visiblePeople } from '../visible';

const RECENT = 20;
/** More than this and loading everything again is quicker. */
const MANY = 200;

const revOf = async (me: string): Promise<number> => (await db.one('select rev from feed where person_id = $1', [me]))?.rev ?? 0;

/** Everything Home needs. */
async function snapshot(me: string): Promise<Snapshot> {
  // The counter is read first. Anything saved while the rest loads is then announced again, never missed.
  const rev = await revOf(me);
  const ids = (text: string, values: unknown[] = [me]) => db.q(text, values).then(rows => rows.map(r => r.id as string));

  const [mine, people, groups, balances, pending, disputed, recentBills, month, actions, unread] = await Promise.all([
    loadMe(db, me),
    visiblePeople(db, me),
    ids("select g.id from groups g join group_members m on m.group_id = g.id where m.person_id = $1 and m.status in ('invited', 'active') order by g.created_at desc, g.id").then(x => readGroups(db, x, me)),
    db.q('select scope, a, b, amount from balances where a = $1 or b = $1 order by scope, a, b', [me]),
    ids("select id from payments where status = 'pending' and (from_person = $1 or to_person = $1) order by created_at desc, id").then(x => readPayments(db, x)),
    ids(
      `select b.id from bills b where b.status = 'active'
         and b.id in (select bill_id from bill_shares where person_id = $1 union select bill_id from bill_payers where person_id = $1)
         and exists (select 1 from disputes d where d.bill_id = b.id and d.kind = 'dispute' and d.state = 'open')
       order by b.created_at desc, b.id`,
    ).then(x => readBills(db, x)),
    ids(`select b.id from bills b where b.status = 'active' and b.id in ${BILLS_I_SEE} order by b.date desc, b.created_at desc, b.id desc limit ${RECENT}`).then(async x => (await readBills(db, x)).map(b => forEyes(b, me))),
    db.q(
      `with m as (select date_trunc('month', now() at time zone 'Asia/Kolkata')::date first)
       select to_char(m.first, 'YYYY-MM') as month, b.category, count(b.id) n, coalesce(sum(b.total), 0) total, coalesce(sum(s.amount), 0) share
       from m left join bills b on b.status = 'active' and b.date >= m.first and b.date < m.first + interval '1 month'
         and b.id in (select bill_id from bill_shares where person_id = $1 union select bill_id from bill_payers where person_id = $1)
       left join bill_shares s on s.bill_id = b.id and s.person_id = $1
       group by 1, 2 order by share desc, total desc, category`,
      [me],
    ),
    db.q('select * from activity where person_id = $1 and needs_action and done_at is null order by created_at desc, id', [me]),
    db.one('select count(*) n from activity where person_id = $1 and read_at is null', [me]),
  ]);

  const byCategory = month.filter(r => r.n > 0).map(r => ({ category: r.category as string, share: r.share as number, total: r.total as number }));
  return {
    rev, me: mine, people, groups,
    balances: balances.map(r => (r.amount > 0 ? { scope: r.scope, from: r.a, to: r.b, amount: r.amount } : { scope: r.scope, from: r.b, to: r.a, amount: -r.amount })),
    pending,
    disputed: disputed.flatMap(b => {
      const by = { disputedBy: b.disputes.filter(d => d.kind === 'dispute' && d.state === 'open').map(d => d.by) };
      return billTransfers({ ...b, ...by }).filter(t => isDisputed(by, t) && (t.from === me || t.to === me)).map(t => ({
        billId: b.id, title: b.title, amount: t.amount, scope: b.groupId ?? DIRECT,
        ...(t.to === me ? { direction: 'owed' as const, personId: t.from } : { direction: 'owe' as const, personId: t.to }),
      }));
    }),
    recentBills,
    month: { month: month[0].month, share: sum(byCategory.map(c => c.share)), total: sum(byCategory.map(c => c.total)), bills: sum(month.map(r => r.n)), byCategory },
    actions: actions.map(toActivityItem),
    unread: unread!.n,
  };
}

/** Asked every few seconds by every open app, so one tiny lookup when nothing has changed. */
async function changes(me: string, since: number): Promise<Changes> {
  const rev = await revOf(me);
  if (rev === since) return { rev, items: [] };
  // Ahead of us: this phone remembers another database, for example after a backup was put back.
  if (since > rev) return { rev, items: [], reset: true };
  const rows = await db.q('select rev, kind, record_id from feed_items where person_id = $1 and rev > $2 and rev <= $3 order by rev limit $4', [me, since, rev, MANY + 1]);
  // Every step of the counter has at least one line. If the next one is gone, it was cleaned up long ago.
  if (rows.length > MANY || rows[0]?.rev !== since + 1) return { rev, items: [], reset: true };
  const seen = new Map(rows.map(r => [`${r.kind}:${r.record_id}`, { kind: r.kind, id: r.record_id ?? undefined } as Changes['items'][number]]));
  return { rev, items: [...seen.values()] };
}

export const routes: Route[] = [
  get('/snapshot', {}, ctx => snapshot(ctx.me.personId)),
  get('/changes', { light: true }, ctx => {
    const since = Number(ctx.query.get('since') ?? 0);
    if (!Number.isSafeInteger(since) || since < 0) throw invalid('Start again', 'since');
    return changes(ctx.me.personId, since);
  }),
];
