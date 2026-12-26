import { waitUntil } from '@vercel/functions';
import type { ActivityKind, Changes } from '../shared/api';
import { DIRECT } from '../shared/money/types';
import { refreshBalances } from './balances';
import { config } from './config';
import { getPool, wrap, type Db } from './db';
import { Fail } from './errors';
import { newId } from './ids';

type FeedKind = Changes['items'][number]['kind'];

export interface Note {
  to: string;
  kind: ActivityKind;
  /** Only for tell() in notify.ts, where nobody is acting. A change always uses its own actor. */
  by?: string;
  needsAction?: boolean;
  billId?: string;
  paymentId?: string;
  groupId?: string;
  /** Only in Activity, without a phone alert. */
  quiet?: boolean;
  /** Small facts for the sentence: title, amount, share, reason. Never receipt text. */
  data?: Record<string, string | number | null>;
}

export interface Tx extends Db {
  /** Who is making this change. */
  by: string;
  /**
   * Take the balances this change touches, before reading the records you will change.
   * `groupId` for a group. `people` (everyone involved, before and after) for direct bills.
   * Call it once, with everything. Then read the record again: it may have moved while you waited.
   */
  lock(what: { groups?: (string | null | undefined)[]; people?: string[] }): Promise<void>;
  /** Tell these people's open apps that a record changed. */
  touch(people: Iterable<string>, kind: FeedKind, id?: string): void;
  /** Add to someone's Activity, and send a phone alert if they want one. The person who acted is skipped. */
  note(n: Note): void;
  /** An action has been answered, so it leaves the "Needs action" list. */
  settle(where: { person?: string; billId?: string; paymentId?: string; groupId?: string; kinds: ActivityKind[] }): Promise<void>;
}

/** Set by server/alerts.ts. Kept separate so a failed alert can never undo a save. */
export type Sender = (by: string, notes: (Note & { id: string })[]) => Promise<void>;
let send: Sender = async () => {};
export const onNotes = (f: Sender) => { send = f; };

/** Alerts still being sent, so tests can wait for them. */
export const inFlight = new Set<Promise<void>>();

const keyOf = (kind: 'g' | 'p', id: string) => `${kind}:${id}`;

/**
 * The only way to change shared data. Everything in `run` is saved together, or nothing is.
 * - The same changeId is only ever applied once. Sending it again returns the first answer.
 * - Balances touched by the change are locked in a fixed order, then worked out again from the bills.
 */
export async function change<T>(by: string, changeId: string, run: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await once(by, changeId, run);
    } catch (e) {
      const code = (e as { code?: string }).code;
      // Two changes got in each other's way. The database undid ours, so it is safe to run again.
      if ((code === '40P01' || code === '40001') && attempt < 4) {
        await new Promise(r => setTimeout(r, 20 * attempt + Math.random() * 30));
        continue;
      }
      throw e;
    }
  }
}

async function once<T>(by: string, changeId: string, run: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let broken: Error | undefined;
  try {
    const base = wrap(client);
    await client.query('begin');
    // A second copy of the same change waits here until the first one finishes.
    const first = await base.one('insert into changes (id, person_id) values ($1, $2) on conflict (id) do nothing returning id', [changeId, by]);
    if (!first) {
      const old = await base.one('select person_id, response from changes where id = $1', [changeId]);
      await client.query('rollback');
      if (old?.person_id !== by) throw new Fail('not-allowed', 'You cannot do this');
      return old.response as T;
    }

    const groups = new Set<string>();
    const direct = new Set<string>();
    let locked = false;
    const touched = new Map<string, { kind: FeedKind; id: string | null }[]>();
    const notes: (Note & { id: string })[] = [];

    const tx: Tx = {
      ...base,
      by,
      async lock({ groups: g = [], people = [] }) {
        if (locked) throw new Error('lock() may be called once per change');
        locked = true;
        g.forEach(x => x && groups.add(x));
        people.forEach(x => direct.add(x));
        const keys = [...[...groups].map(x => keyOf('g', x)), ...[...direct].map(x => keyOf('p', x))].sort();
        for (const k of keys) await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [k]);
      },
      touch(people, kind, id) {
        for (const p of people) {
          const list = touched.get(p) ?? [];
          if (!list.some(i => i.kind === kind && i.id === (id ?? null))) list.push({ kind, id: id ?? null });
          touched.set(p, list);
        }
      },
      note(n) {
        if (n.to !== by) notes.push({ ...n, id: newId() });
      },
      async settle({ person, billId, paymentId, groupId, kinds }) {
        const done = await base.q(
          `update activity set done_at = now(), read_at = coalesce(read_at, now())
           where needs_action and done_at is null and kind = any($1)
             and ($2::uuid is null or person_id = $2) and ($3::uuid is null or bill_id = $3)
             and ($4::uuid is null or payment_id = $4) and ($5::uuid is null or group_id = $5)
           returning person_id`,
          [kinds, person ?? null, billId ?? null, paymentId ?? null, groupId ?? null],
        );
        tx.touch(done.map(d => d.person_id), 'activity');
      },
    };

    const result = await run(tx);

    for (const g of groups) await refreshBalances(tx, g);
    if (direct.size) await refreshBalances(tx, DIRECT, [...direct]);

    if (notes.length) {
      await base.q(
        `insert into activity (id, person_id, kind, needs_action, by_person, bill_id, payment_id, group_id, data)
         select (n->>'id')::uuid, (n->>'to')::uuid, n->>'kind', coalesce((n->>'needsAction')::boolean, false), $2, (n->>'billId')::uuid, (n->>'paymentId')::uuid, (n->>'groupId')::uuid, coalesce(n->'data', '{}')
         from jsonb_array_elements($1::jsonb) n`,
        [JSON.stringify(notes), by],
      );
      tx.touch(notes.map(n => n.to), 'activity');
    }
    if (touched.size) {
      const items = [...touched].flatMap(([p, list]) => list.map(i => ({ p, ...i })));
      // Counters are always raised in the same order, so two changes never wait for each other.
      await base.q(
        `with up as (
           insert into feed (person_id, rev) select p, 1 from unnest($1::uuid[]) p order by p
           on conflict (person_id) do update set rev = feed.rev + 1 returning person_id, rev
         )
         insert into feed_items (person_id, rev, kind, record_id)
         select up.person_id, up.rev, i.kind, i.id from up join unnest($2::uuid[], $3::text[], $4::uuid[]) i (p, kind, id) on i.p = up.person_id`,
        [[...touched.keys()], items.map(i => i.p), items.map(i => i.kind), items.map(i => i.id)],
      );
    }
    await base.q('update changes set response = $2 where id = $1', [changeId, JSON.stringify(result ?? {})]);
    await client.query('commit');

    if (notes.length) {
      const job: Promise<void> = send(by, notes).catch(() => {}).finally(() => inFlight.delete(job));
      inFlight.add(job);
      if (config.onVercel) waitUntil(job);
    }
    return (result ?? {}) as T;
  } catch (e) {
    await client.query('rollback').catch(x => { broken = x; });
    throw e;
  } finally {
    client.release(broken);
  }
}
