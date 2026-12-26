import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Bill, BillInput, Group, Me, Person, Snapshot } from '../../shared/api';
import { renewPush } from '../device/push';
import { online, type Problem } from './api';
import { entry, saving, session, snapshot, stale, start, watch, type Entry, type Pages, type QueryState, type Session } from './core';
import { lasting } from './idb';
import { asBill, fixItem, outbox, removeItem, retryItem, type ListedBill, type OutboxItem } from './outbox';

export { useSave, type Save } from './save';
export { useBlobUrl, useReceipt } from './images';
export { useConfig } from './config';
export { ApiFail, lostConnection, type Problem } from './api';
export type { ListedBill, OutboxItem } from './outbox';
export type { Session, SessionState } from './core';

/** Who is here. The first screen that asks also starts loading and live updates. */
let renewed = false;
export function useSession(): Session {
  useEffect(start, []);
  const s = session.use();
  useEffect(() => {
    if (s.state !== 'in' || renewed) return;
    renewed = true;
    void renewPush();
  }, [s.state]);
  return s;
}
export const useSnapshot = (): Snapshot | undefined => snapshot.use();
export const useMe = (): Me | undefined => snapshot.use()?.me;
const NOBODY: Person[] = [];
/** Everyone you share something with, without you. */
export const usePeople = (): Person[] => {
  const s = snapshot.use();
  return useMemo(() => s?.people.filter(p => p.id !== s.me.personId) ?? NOBODY, [s]);
};
/** Works for your own ID too. */
export function usePerson(id: string | null | undefined): Person | undefined {
  const s = snapshot.use();
  return useMemo(() => {
    if (!s || !id) return undefined;
    const p = s.people.find(x => x.id === id);
    if (p || id !== s.me.personId) return p;
    const { personId, name, photo, color, upi } = s.me;
    return { id: personId, name, photo, color, upi, kind: 'user' };
  }, [s, id]);
}
export const useGroup = (id: string | null | undefined): Group | undefined => snapshot.use()?.groups.find(g => g.id === id);

export interface Sync {
  online: boolean;
  /** Saves running now, plus bills waiting to be sent. */
  saving: number;
  /** What is on screen is a saved copy that the server has not confirmed. */
  stale: boolean;
  /** Waiting bills the server refused. They need the person. */
  failed: number;
  /** False in private windows: waiting bills are lost when the tab closes. */
  keeps: boolean;
}
export function useSync(): Sync {
  const [on, busy, old, list] = [online.use(), saving.use(), stale.use(), outbox.use()];
  return useMemo(() => {
    const failed = list.filter(i => i.state === 'refused').length;
    return { online: on, saving: busy + list.length - failed, stale: old, failed, keeps: lasting };
  }, [on, busy, old, list]);
}

const nothing = () => () => {};
const NONE: QueryState<never> = { loading: false };
function useEntry<T>(e: Entry<T> | null): QueryState<T> {
  useEffect(() => (e ? watch(e as Entry) : undefined), [e]);
  return useSyncExternalStore(e?.state.sub ?? nothing, e?.state.get ?? (() => NONE as QueryState<T>));
}

export interface Query<T> { data?: T; error?: Problem; loading: boolean; reload: () => Promise<void> }
/** Any GET address of the API. Saved answers show at once, and it stays fresh while the screen is open. null: ask nothing. */
export function useQuery<T>(path: string | null): Query<T> {
  const e = path === null ? null : entry<T>(path);
  const s = useEntry(e);
  return useMemo(() => ({ ...s, reload: async () => e?.load() }), [s, e]);
}

export interface PagesQuery<T> { items: T[]; error?: Problem; loading: boolean; /** There are older ones. */ more: boolean; loadMore: () => Promise<void>; reload: () => Promise<void> }
/** For lists that come in pages. */
export function usePages<T>(path: string | null): PagesQuery<T> {
  const e = path === null ? null : entry<Pages<T>>(path, true);
  const s = useEntry(e);
  return useMemo(() => ({
    items: s.data?.items ?? [], error: s.error, loading: s.loading, more: !!s.data?.next,
    loadMore: async () => { if (e && s.data?.next && !s.loading) { e.pages++; await e.load(); } },
    reload: async () => e?.load(),
  }), [s, e]);
}

/** Bills that wait on this phone. */
export function useOutbox(): { items: OutboxItem[]; retry: typeof retryItem; fix: (id: string, bill: BillInput) => Promise<void>; remove: (id: string) => Promise<void> } {
  const items = outbox.use();
  return useMemo(() => ({ items, retry: retryItem, fix: fixItem, remove: removeItem }), [items]);
}

/**
 * A list of bills with the waiting ones in it, newest first. Waiting ones have `waiting` set. Never add them to balances.
 * `where`: only waiting bills of one group (null for direct ones), or with one person.
 */
export function useBillsWithWaiting(bills: Bill[] | undefined, where: { groupId?: string | null; personId?: string } = {}): ListedBill[] {
  const items = outbox.use();
  const { groupId, personId } = where;
  return useMemo(() => {
    const real: ListedBill[] = bills ?? [];
    const waiting = items
      .filter(i => (groupId === undefined || i.bill.groupId === groupId) && (!personId || i.bill.participants.includes(personId) || i.bill.payers.some(p => p.id === personId)))
      .filter(i => !real.some(b => b.id === i.id))
      .map(asBill);
    return waiting.length ? [...waiting, ...real].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt) : real;
  }, [bills, items, groupId, personId]);
}
