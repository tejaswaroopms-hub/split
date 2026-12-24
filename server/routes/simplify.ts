import { z } from 'zod';
import type { Transfer } from '../../shared/api';
import { scopeNets, scopePairs, type Entry } from '../../shared/money/ledger';
import { EXACT_LIMIT, rearrange, simplify } from '../../shared/money/simplify';
import type { Id, Paise } from '../../shared/money/types';
import { savedPairs } from '../balances';
import { MAX_TOTAL, pid } from '../billInput';
import { change, type Tx } from '../change';
import { db, type Db } from '../db';
import { Fail, invalid, notAllowed, notFound } from '../errors';
import { changeId, newId } from '../ids';
import { groupPeople, groupRole, idFrom, readGroups, withAccounts } from '../read';
import { get, post, type Route } from '../router';

const asLines = (scope: string, list: Transfer[]): Entry[] => list.map(t => ({ ...t, scope, kind: 'simplify', id: scope, at: 0 }));
const netsOf = (list: Transfer[]) => scopeNets(asLines('g', list), 'g');
const tidy = (list: Transfer[]) => JSON.stringify(list.map(t => [t.from, t.to, t.amount]).sort());
const open = (nets: Record<Id, Paise>) => Object.entries(nets).filter(([, v]) => v !== 0);

interface View { now: Transfer[]; plan: Transfer[]; nets: Record<Id, Paise>; exact: boolean }

/** Today's payments beside the simpler plan. When the plan would not save a payment, both are the same. */
async function view(q: Db, groupId: string): Promise<View> {
  const now = await savedPairs(q, groupId);
  const nets: Record<Id, Paise> = { ...Object.fromEntries((await groupPeople(q, groupId)).map(p => [p, 0])), ...netsOf(now) };
  const best = simplify(nets);
  return { now, plan: best.length < now.length ? best : now, nets, exact: open(nets).length <= EXACT_LIMIT };
}

/** Only the owner changes how a group settles. Locks the group first, so no bill or payment can slip in between. */
async function asOwner(tx: Tx, id: string) {
  await tx.lock({ groups: [id] });
  const role = await groupRole(tx, tx.by, id);
  if (!role) throw notFound();
  if (role !== 'owner') throw notAllowed('Only the group owner can do this');
  const g = (await tx.one('select name, deleted_at from groups where id = $1', [id]))!;
  if (g.deleted_at) throw invalid('This group was deleted. Restore it first');
  return g.name as string;
}

async function tellAll(tx: Tx, id: string, title: string, kind: 'plan-applied' | 'plan-undone', payments: number) {
  const can = await withAccounts(tx, await groupPeople(tx, id));
  tx.touch(can, 'group', id);
  for (const to of can) tx.note({ to, kind, groupId: id, data: { title, payments } });
}

/** Balances are written when the change ends, so the group is read again after that. */
const asNow = async (id: string, me: string) => ({ group: (await readGroups(db, [id], me))[0] });

const transfer = z.object({ from: pid, to: pid, amount: z.int().min(1).max(MAX_TOTAL * 100) });

export const routes: Route[] = [
  get('/groups/:id/simplify', {}, async ctx => {
    const id = idFrom(ctx.params.id);
    if (!(await groupRole(db, ctx.me.personId, id))) throw notFound();
    return view(db, id);
  }),

  post('/groups/:id/simplify', { body: z.object({ changeId, plan: z.array(transfer).max(1000) }) }, async (ctx, o) => {
    const id = idFrom(ctx.params.id);
    const me = ctx.me.personId;
    await change(me, o.changeId, async tx => {
      const title = await asOwner(tx, id);
      const fresh = await view(tx, id);
      if (tidy(o.plan) !== tidy(fresh.plan)) throw new Fail('conflict', 'The balances changed while you were looking. Check the new plan', { latest: fresh });
      if (tidy(fresh.now) === tidy(fresh.plan)) throw invalid(fresh.now.length ? 'This group already has the fewest payments' : 'Nobody owes anything in this group');

      const entries = rearrange(fresh.now, fresh.plan);
      // Before saving: the debts must become exactly the plan, and nobody may end up with more or less than before.
      const after = scopePairs(asLines(id, [...fresh.now, ...entries]), id);
      if (tidy(after) !== tidy(fresh.plan) || JSON.stringify(open(netsOf(after)).sort()) !== JSON.stringify(open(fresh.nets).sort())) throw new Error('plan changes a total');

      // An earlier plan stays in the books, and this one is added on top. So undoing this one brings back what was there just before it.
      await tx.q('insert into simplify_plans (id, group_id, transfers, entries, applied_by, applied_at) values ($1, $2, $3, $4, $5, clock_timestamp())', [newId(), id, JSON.stringify(fresh.plan), JSON.stringify(entries), me]);
      await tellAll(tx, id, title, 'plan-applied', fresh.plan.length);
      return {};
    });
    return asNow(id, me);
  }),

  post('/groups/:id/simplify/undo', { body: z.object({ changeId }) }, async (ctx, o) => {
    const id = idFrom(ctx.params.id);
    const me = ctx.me.personId;
    await change(me, o.changeId, async tx => {
      const title = await asOwner(tx, id);
      const [group] = await readGroups(tx, [id], me);
      if (!group.plan) throw invalid('There is no plan to undo');
      if (!group.plan.canUndo) throw invalid('Someone has recorded a payment or left the group since, so the plan can no longer be undone');
      await tx.q('update simplify_plans set undone_by = $2, undone_at = clock_timestamp() where id = $1', [group.plan.id, me]);
      await tellAll(tx, id, title, 'plan-undone', group.plan.transfers.length);
      return {};
    });
    return asNow(id, me);
  }),
];
