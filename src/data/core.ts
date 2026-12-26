import type { Changes, Me, Page, Snapshot } from '../../shared/api';
import { ApiFail, get, lostConnection, online, send, toProblem, whenRefused, type Problem } from './api';
import { cell, single, type Cell } from './cell';
import { idb } from './idb';

/**
 * Who is signed in, the snapshot, every answer on screen, and live updates.
 * Everything saved on the phone belongs to one account and goes when that account leaves.
 */

export type SessionState = 'loading' | 'out' | 'waiting' | 'closed' | 'setup' | 'in';
export interface Session { state: SessionState; message?: string }
export interface Account { id: string; email: string }

export const session = cell<Session>({ state: 'loading' });
export const snapshot = cell<Snapshot | undefined>(undefined);
/** True while the numbers on screen are saved ones that the server has not confirmed yet. */
export const stale = cell(false);
/** Saves running right now. */
export const saving = cell(0);

let account: Account | null = null;
export const currentAccount = () => account;
/** Goes up when the account changes, so late answers for the old one are dropped. */
let epoch = 0;

/** Tells the other open tabs of Split. */
const tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('split');
export type TabMessage = 'changed' | 'account' | 'outbox';
export const tellTabs = (m: TabMessage) => tabs?.postMessage(m);
export const hearTabs = (f: (m: TabMessage) => void) => tabs?.addEventListener('message', e => f(e.data as TabMessage));

const inside = () => ['in', 'setup'].includes(session.get().state);
const enter = (me: Me) => {
  const state = me.setupDone ? 'in' : 'setup';
  if (session.get().state !== state) session.set({ state });
};

/* ---------- answers on screen ---------- */

export interface QueryState<T> { data?: T; error?: Problem; loading: boolean }
export interface Entry<T = unknown> {
  path: string;
  state: Cell<QueryState<T>>;
  users: number;
  dirty: boolean;
  /** How many pages are open. */
  pages: number;
  load: () => Promise<void>;
}
const entries = new Map<string, Entry<any>>();
const EMPTY: QueryState<never> = { loading: true };

export interface Pages<T> { items: T[]; next?: string }

/** `paged` keeps every opened page of a list together and reloads them together. */
export function entry<T>(path: string, paged = false): Entry<T> {
  const key = (paged ? 'pages ' : '') + path;
  const had = entries.get(key);
  if (had) return had;
  const state = cell<QueryState<T>>(EMPTY);
  const e: Entry<T> = {
    path, state, users: 0, dirty: true, pages: 1,
    load: single(async () => {
      const mine = epoch;
      e.dirty = false;
      if (!state.get().data) {
        const kept = await saved<T>(key);
        if (kept !== undefined && mine === epoch && !state.get().data) state.set({ data: kept, loading: true });
      }
      if (!state.get().loading) state.set({ ...state.get(), loading: true });
      try {
        const data = paged ? await readPages(path, e.pages) as T : await get<T>(path);
        if (mine !== epoch) return;
        state.set({ data, loading: false });
        keep(key, data);
      } catch (x) {
        if (mine !== epoch) return;
        const error = toProblem(x);
        const gone = error.code === 'not-found' || error.code === 'not-allowed' || error.code === 'gone';
        if (gone) void idb.del('cache', cacheKey(key)).catch(() => {});
        else e.dirty = true;
        const data = gone ? undefined : state.get().data;
        // Saved data with no connection is not an error: the app shows that it is offline.
        state.set({ data, error: data !== undefined && lostConnection(error) ? undefined : error, loading: false });
      }
    }),
  };
  entries.set(key, e);
  return e;
}

async function readPages<T>(path: string, count: number): Promise<Pages<T>> {
  const items: T[] = [];
  let next: string | undefined;
  for (let i = 0; i < count; i++) {
    const p: Page<T> = await get(path + (next ? `${path.includes('?') ? '&' : '?'}before=${encodeURIComponent(next)}` : ''));
    items.push(...p.items);
    next = p.next;
    if (!next) break;
  }
  return { items, next };
}

/** A screen shows this answer now. Load it, and keep it fresh until the screen closes. */
export function watch(e: Entry): () => void {
  e.users++;
  void e.load();
  return () => { e.users--; };
}

const cacheKey = (key: string) => `${account?.id}|${key}`;
const saved = async <T>(key: string) => (account ? (await idb.get<{ data: T }>('cache', cacheKey(key)).catch(() => undefined))?.data : undefined);
let kept = 0;
function keep(key: string, data: unknown) {
  if (!account) return;
  void idb.put('cache', cacheKey(key), { data, at: Date.now() }).then(() => (++kept % 40 === 0 ? prune() : undefined)).catch(() => {});
}
/** Keep the 200 newest answers. */
async function prune() {
  const [keys, all] = await Promise.all([idb.keys('cache'), idb.all<{ at: number }>('cache')]);
  const old = keys.map((k, i) => ({ k, at: k.endsWith('|/snapshot') ? Infinity : all[i]?.at ?? 0 })).sort((a, b) => b.at - a.at).slice(200);
  for (const o of old) await idb.del('cache', o.k);
}

/** Does this address show something that changed? */
export function affected(path: string, items: Changes['items']): boolean {
  const [where, query = ''] = path.split('?');
  const parts = where.split('/').filter(Boolean);
  return items.some(({ kind, id }) => {
    if (parts[0] === 'bills') return parts[1] ? (kind === 'bill' && parts[1] === id) || kind === 'group' || kind === 'person' : kind === 'bill' || kind === 'person' || (kind === 'group' && (!query.includes('scope=') || query.includes(id ?? '')));
    if (parts[0] === 'payments') return parts[1] ? kind === 'payment' && parts[1] === id : kind === 'payment' || kind === 'person';
    // A Simplify plan moves with every bill and payment.
    if (parts[0] === 'groups') return kind === 'bill' || kind === 'payment' || (kind === 'group' && parts[1] === id);
    if (parts[0] === 'activity') return kind === 'activity';
    if (parts[0] === 'access') return kind === 'activity' || kind === 'person';
    if (parts[0] === 'sessions') return kind === 'me' || kind === 'activity';
    return kind === 'me' || kind === 'person';
  });
}

/* ---------- snapshot ---------- */

let snapshotDirty = false;
/** How often opening the app failed without an answer about who is signed in. 0: we know. */
let unsure = 0;
let again: ReturnType<typeof setTimeout> | undefined;
/**
 * A weak connection while opening does not mean signed out. Keep asking until the server says yes or no.
 * After two quick tries the start screen shows, but the app still opens by itself when an answer comes.
 */
function askAgain(message: string) {
  unsure++;
  if (unsure > 2) session.set({ state: 'out', message });
  clearTimeout(again);
  again = setTimeout(() => { if (unsure) void loadSnapshot(); }, Math.min(1000 * 2 ** (unsure - 1), 20_000));
}
export const loadSnapshot = single(async () => {
  const mine = epoch;
  try {
    const s = await get<Snapshot>('/snapshot');
    if (mine !== epoch) return;
    unsure = 0;
    // Another tab signed in as someone else.
    if (account && account.id !== s.me.personId) await forget();
    await become(s.me);
    const lost = snapshot.get()?.groups.some(g => !s.groups.some(n => n.id === g.id));
    // Out of a group: its saved lists must not stay on this phone.
    if (lost) await idb.clear('cache').catch(() => {});
    snapshotDirty = false;
    if (seen === null) seen = s.rev;
    snapshot.set(s);
    stale.set(false);
    keep('/snapshot', s);
    enter(s.me);
  } catch (e) {
    const p = toProblem(e);
    // A plain no: signed out, waiting or closed.
    if (['signed-out', 'waiting', 'closed'].includes(p.code)) unsure = 0;
    if (mine !== epoch) return;
    snapshotDirty = true;
    stale.set(!!snapshot.get());
    if (unsure || (session.get().state === 'loading' && !['signed-out', 'waiting', 'closed'].includes(p.code))) askAgain(p.message);
    else if (session.get().state === 'loading') session.set({ state: 'out', message: p.message });
  }
});

/** Remember whose data this phone holds. */
export async function become(me: Me) {
  if (account?.id === me.personId && account.email === me.email) return;
  account = { id: me.personId, email: me.email };
  await idb.put('kv', 'account', account).catch(() => {});
}

/* ---------- leaving ---------- */

const leaving: (() => void | Promise<void>)[] = [];
/** Other parts of the app clear what they hold when an account leaves. */
export const onForget = (f: () => void | Promise<void>) => { leaving.push(f); };

/** Empty the screen's memory, but leave unsent bills on the phone for when this person is back. */
function blank() {
  epoch++;
  seen = null;
  snapshotDirty = false;
  snapshot.set(undefined);
  stale.set(false);
  for (const e of entries.values()) { e.dirty = true; e.pages = 1; e.state.set(EMPTY); }
}

/** Remove everything this phone holds for the account. */
export async function forget() {
  blank();
  account = null;
  await Promise.all([
    ...(['cache', 'images', 'outbox'] as const).map(s => idb.clear(s).catch(() => {})),
    idb.keys('kv').then(keys => Promise.all(keys.filter(k => k !== 'config' && k !== 'end-session').map(k => idb.del('kv', k)))).catch(() => {}),
    ...leaving.map(async f => f()),
  ]);
}

whenRefused(e => {
  if (e.code === 'signed-out' && session.get().state !== 'out') {
    const was = inside();
    blank();
    // Someone may have ended this session from another phone, so saved bills and images go now. Unsent bills wait.
    void Promise.all([idb.clear('cache'), idb.clear('images')]).catch(() => {});
    const blocked = sessionStorage.getItem('split-wait');
    session.set(blocked ? JSON.parse(blocked) : { state: 'out', message: was ? 'Please sign in again' : undefined });
  } else if (e.code === 'waiting' || e.code === 'closed') hold({ state: e.code, message: e.message });
});

/** Signed in with Google, but not let in yet. Remembered until the tab closes. */
export function hold(s: Session | null) {
  if (!s) return sessionStorage.removeItem('split-wait');
  sessionStorage.setItem('split-wait', JSON.stringify(s));
  session.set(s);
}

/* ---------- live updates ---------- */

const EVERY = 4000;
const IDLE = 5 * 60_000;
/** The last change number we acted on. */
let seen: number | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let fails = 0;
let touched = Date.now();
let resting = false;
const awake = () => document.visibilityState === 'visible' && Date.now() - touched < IDLE;

export async function refresh(items: Changes['items'] | 'all') {
  const reload = [...entries.values()].filter(e => {
    const hit = e.dirty || items === 'all' || affected(e.path, items);
    if (hit) e.dirty = true;
    return hit && e.users > 0;
  });
  await Promise.all([loadSnapshot(), ...reload.map(e => e.load())]);
}

const ask = single(async () => {
  if (!inside()) return;
  const mine = epoch;
  try {
    if (seen === null) return await loadSnapshot();
    const c = await get<Changes>(`/changes?since=${seen}`);
    if (mine !== epoch) return;
    fails = 0;
    const moved = c.reset || c.rev !== seen;
    seen = c.rev;
    if (moved) await refresh(c.reset ? 'all' : c.items);
    else {
      if (snapshotDirty) await loadSnapshot();
      else stale.set(false);
      await Promise.all([...entries.values()].filter(e => e.dirty && e.users > 0).map(e => e.load()));
    }
  } catch (e) {
    fails++;
    if (lostConnection(e)) stale.set(true);
  }
});

function poll() {
  clearTimeout(timer);
  if (!inside()) return;
  if (!awake()) { resting = true; return; }
  resting = false;
  const began = Date.now();
  void ask().finally(() => {
    clearTimeout(timer);
    const wait = Math.min(EVERY * 2 ** fails, 60_000);
    timer = setTimeout(poll, Math.max(0, began + wait - Date.now()));
  });
}

/** Look for changes now. */
export function wake() {
  touched = Date.now();
  if (inside()) poll();
  else if (unsure) void loadSnapshot();
}

/** Something of ours was saved: show it here and in our other tabs. Waits a moment so the next screen is right. */
export async function afterChange(me?: Me) {
  const s = snapshot.get();
  if (me && s) { snapshot.set({ ...s, me }); enter(me); }
  tellTabs('changed');
  await Promise.race([refresh('all'), new Promise(r => setTimeout(r, 1500))]);
}

/* ---------- start ---------- */

/** outbox.ts adds itself here: called when there may be a connection. */
const senders: (() => void)[] = [];
export const onConnected = (f: () => void) => { senders.push(f); };
const connected = () => senders.forEach(f => f());

let started = false;
/** Runs once, when the first screen asks who is signed in. */
export function start() {
  if (started) return;
  started = true;
  for (const n of ['pointerdown', 'keydown', 'wheel', 'touchmove']) addEventListener(n, () => { touched = Date.now(); if (resting) poll(); }, { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { fails = 0; wake(); connected(); } });
  addEventListener('focus', () => { fails = 0; wake(); });
  addEventListener('online', () => { fails = 0; online.set(true); wake(); connected(); });
  addEventListener('offline', () => { online.set(false); if (snapshot.get()) stale.set(true); });
  online.sub(() => { if (online.get()) connected(); });
  session.sub(() => { if (inside()) { poll(); connected(); } });
  hearTabs(m => {
    if (m === 'account') location.reload();
    else if (m === 'changed' && inside()) poll();
  });
  void boot();
}

async function boot() {
  account = (await idb.get<Account>('kv', 'account').catch(() => undefined)) ?? null;
  // Signed out while offline: finish it on the server first.
  if (await idb.get('kv', 'end-session').catch(() => undefined)) {
    try {
      await send('DELETE', '/session', {});
      await idb.del('kv', 'end-session');
    } catch (e) {
      if (!(e instanceof ApiFail) || e.code !== 'signed-out') return session.set({ state: 'out' });
      await idb.del('kv', 'end-session').catch(() => {});
    }
  }
  const s = await saved<Snapshot>('/snapshot');
  if (s) {
    snapshot.set(s);
    stale.set(true);
    seen = s.rev;
    enter(s.me);
  }
  await loadSnapshot();
}
