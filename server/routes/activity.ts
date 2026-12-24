import { z } from 'zod';
import type { ActivityItem, ActivityKind, Page } from '../../shared/api';
import { toActivityItem } from '../activityItem';
import '../alerts';
import { change } from '../change';
import { db } from '../db';
import { invalid, notFound } from '../errors';
import { changeId, id } from '../ids';
import { bump } from '../notify';
import { del, get, post, type Route } from '../router';
import { transaction } from '../transaction';
import { visiblePeople } from '../visible';

const PAGE = 30;
const FILTERS: Record<string, ActivityKind[] | null> = {
  all: null,
  action: null,
  payments: ['payment-asks', 'payment-confirmed', 'payment-rejected', 'payment-changed', 'payment-cancelled'],
  edits: ['bill-edited', 'bill-deleted', 'bill-restored', 'group-changed', 'plan-applied', 'plan-undone'],
};
const token = z.object({ token: z.string().regex(/^[\w:.-]{10,4096}$/, 'This alert token is not valid') });

export const routes: Route[] = [
  get('/activity', {}, async (ctx): Promise<Page<ActivityItem>> => {
    const filter = ctx.query.get('filter') ?? 'all';
    if (!Object.hasOwn(FILTERS, filter)) throw invalid('Unknown filter', 'filter');
    // The cursor is the time in millionths of a second, then the id, so items saved together keep their order.
    const cursor = ctx.query.get('before')?.match(/^(\d{1,17})_([0-9a-f-]{36})$/);
    if (ctx.query.get('before') && !(cursor && id.safeParse(cursor[2]).success)) throw invalid('Unknown page', 'before');
    const rows = await db.q(
      `select *, (extract(epoch from created_at) * 1000000)::bigint us from activity
       where person_id = $1 and ($2::text[] is null or kind = any($2)) and (not $3 or (needs_action and done_at is null))
         and ($4::bigint is null or (created_at, id) < ('epoch'::timestamptz + $4::bigint * interval '1 microsecond', $5::uuid))
       order by created_at desc, id desc limit $6`,
      [ctx.me.personId, FILTERS[filter], filter === 'action', cursor?.[1] ?? null, cursor?.[2] ?? null, PAGE + 1],
    );
    const items = rows.slice(0, PAGE);
    const last = items.at(-1);
    return { items: items.map(toActivityItem), next: rows.length > PAGE ? `${last!.us}_${last!.id}` : undefined };
  }),

  // Marks items as seen. An item that still needs an answer stays in the "Needs action" list.
  post('/activity/read', { body: z.object({ ids: z.array(id).max(500).optional() }) }, async (ctx, b) => {
    await transaction(async tx => {
      const seen = await tx.q('update activity set read_at = now() where person_id = $1 and read_at is null and ($2::uuid[] is null or id = any($2)) returning id', [ctx.me.personId, b.ids ?? null]);
      if (seen.length) await bump(tx, ctx.me.personId, 'activity');
    });
    return {};
  }),

  post('/push', { perMinute: 20, body: token }, async (ctx, b) => {
    await transaction(async tx => {
      await tx.q('select 1 from users where id = $1 for update', [ctx.me.userId]);
      // On a shared phone the token moves to whoever is signed in now.
      await tx.q(
        `insert into push_tokens (token, user_id, session_id) values ($1, $2, $3)
         on conflict (token) do update set user_id = $2, session_id = $3, created_at = now()`,
        [b.token, ctx.me.userId, ctx.me.sessionId],
      );
      await tx.q('delete from push_tokens where user_id = $1 and token not in (select token from push_tokens where user_id = $1 order by created_at desc, token = $2 desc limit 10)', [ctx.me.userId, b.token]);
    });
    return {};
  }),
  del('/push', { body: token }, async (ctx, b) => {
    await db.q('delete from push_tokens where token = $1 and user_id = $2', [b.token, ctx.me.userId]);
    return {};
  }),

  get('/mutes', {}, async ctx => ({ mutes: await db.q('select target_kind kind, target_id id from mutes where person_id = $1', [ctx.me.personId]) })),
  post('/mutes', { body: z.object({ changeId, kind: z.enum(['group', 'person']), id, on: z.boolean() }) }, async (ctx, b) => {
    const me = ctx.me.personId;
    return change(me, b.changeId, async tx => {
      if (b.on) {
        const known = b.kind === 'group' ? await tx.one('select 1 from group_members where group_id = $1 and person_id = $2', [b.id, me]) : (await visiblePeople(tx, me, b.id))[0];
        if (!known) throw notFound();
        await tx.q('insert into mutes (person_id, target_kind, target_id) values ($1, $2, $3) on conflict do nothing', [me, b.kind, b.id]);
      } else await tx.q('delete from mutes where person_id = $1 and target_kind = $2 and target_id = $3', [me, b.kind, b.id]);
      tx.touch([me], 'me');
      return {};
    });
  }),
];
