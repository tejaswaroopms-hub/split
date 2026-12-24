import { useSyncExternalStore } from 'react';

/** One value that screens can watch. */
export interface Cell<T> { get(): T; set(v: T): void; sub(f: () => void): () => void; use(): T }

export function cell<T>(value: T): Cell<T> {
  const subs = new Set<() => void>();
  const get = () => value;
  const sub = (f: () => void) => (subs.add(f), () => void subs.delete(f));
  return {
    get, sub,
    set(v) { if (!Object.is(v, value)) { value = v; [...subs].forEach(f => f()); } },
    use: () => useSyncExternalStore(sub, get),
  };
}

/** Never runs twice at once. Asking again while it runs makes it run once more afterwards, so the last answer is always the newest. */
export function single(run: () => Promise<void>) {
  let busy: Promise<void> | null = null;
  let again = false;
  return (): Promise<void> => {
    if (busy) { again = true; return busy; }
    busy = (async () => { do { again = false; await run(); } while (again); })().finally(() => { busy = null; });
    return busy;
  };
}
