/** Small wrapper over the phone's own database. Falls back to memory in private windows that do not allow it. */
const STORES = ['kv', 'cache', 'images', 'outbox'] as const;
export type StoreName = (typeof STORES)[number];

const memory = Object.fromEntries(STORES.map(s => [s, new Map<string, unknown>()])) as Record<StoreName, Map<string, unknown>>;
let opening: Promise<IDBDatabase | null> | null = null;
/** False when things are only kept until the tab closes. */
export let lasting = true;

function open(): Promise<IDBDatabase | null> {
  return (opening ??= new Promise<IDBDatabase | null>(done => {
    const give = () => { lasting = false; done(null); };
    try {
      const r = indexedDB.open('split', 1);
      r.onupgradeneeded = () => STORES.forEach(s => r.result.objectStoreNames.contains(s) || r.result.createObjectStore(s));
      r.onsuccess = () => {
        // The browser may close it (low space, a newer version). Open it again next time.
        r.result.onclose = () => { opening = null; };
        r.result.onversionchange = () => { r.result.close(); opening = null; };
        done(r.result);
      };
      r.onerror = give;
      setTimeout(give, 4000);
    } catch { give(); }
  }));
}

async function run<T>(store: StoreName, mode: IDBTransactionMode, act: (s: IDBObjectStore) => IDBRequest<any>, plain: (m: Map<string, unknown>) => T, retry = true): Promise<T> {
  const db = await open();
  if (!db) return plain(memory[store]);
  try {
    return await new Promise<T>((done, fail) => {
      const t = db.transaction(store, mode);
      const r = act(t.objectStore(store));
      t.oncomplete = () => done(r.result as T);
      t.onerror = t.onabort = () => fail(t.error ?? new Error('storage'));
    });
  } catch (e) {
    if (retry && (e as Error).name === 'InvalidStateError') { opening = null; return run(store, mode, act, plain, false); }
    throw e;
  }
}

export const idb = {
  get: <T>(s: StoreName, key: string) => run<T | undefined>(s, 'readonly', o => o.get(key), m => m.get(key) as T),
  put: (s: StoreName, key: string, v: unknown) => run<unknown>(s, 'readwrite', o => o.put(v, key), m => m.set(key, v)).then(() => {}),
  del: (s: StoreName, key: string) => run<unknown>(s, 'readwrite', o => o.delete(key), m => m.delete(key)).then(() => {}),
  clear: (s: StoreName) => run<unknown>(s, 'readwrite', o => o.clear(), m => m.clear()).then(() => {}),
  all: <T>(s: StoreName) => run<T[]>(s, 'readonly', o => o.getAll(), m => [...m.values()] as T[]),
  keys: (s: StoreName) => run<IDBValidKey[]>(s, 'readonly', o => o.getAllKeys(), m => [...m.keys()]).then(k => k as string[]),
  /** Is storage kept after the tab closes? */
  lasts: () => open().then(d => !!d),
};
