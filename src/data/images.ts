import { useEffect, useState } from 'react';
import { call, toProblem, type Problem } from './api';
import { currentAccount } from './core';
import { idb } from './idb';

/** Receipt images, kept on the phone for reading offline. The 60 used last stay. */
interface Kept { id: string; blob: Blob; at: number }
const LIMIT = 60;
const keyOf = (id: string) => `${currentAccount()?.id}|${id}`;

export async function keepImage(id: string, blob: Blob) {
  try {
    await idb.put('images', keyOf(id), { id, blob, at: Date.now() } satisfies Kept);
    const keys = await idb.keys('images');
    if (keys.length <= LIMIT) return;
    const all = await idb.all<Kept>('images');
    const old = keys.map((k, i) => ({ k, at: all[i]?.at ?? 0 })).sort((a, b) => b.at - a.at).slice(LIMIT);
    for (const o of old) await idb.del('images', o.k);
  } catch { /* no room: it can be loaded again */ }
}

export async function loadImage(id: string): Promise<Blob> {
  const had = await idb.get<Kept>('images', keyOf(id)).catch(() => undefined);
  if (had) {
    void keepImage(id, had.blob);
    return had.blob;
  }
  const blob = await (await call('/receipts/' + id)).blob();
  void keepImage(id, blob);
  return blob;
}

/** An address for <img src>, for an image held on the phone. */
export function useBlobUrl(blob: Blob | null | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return setUrl(undefined);
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

/** The receipt of a bill or payment, ready for <img src>. */
export function useReceipt(id: string | undefined): { url?: string; loading: boolean; error?: Problem } {
  const [s, set] = useState<{ id?: string; blob?: Blob; error?: Problem }>({});
  useEffect(() => {
    if (!id) return;
    let on = true;
    loadImage(id).then(blob => on && set({ id, blob }), e => on && set({ id, error: toProblem(e) }));
    return () => { on = false; };
  }, [id]);
  const mine = s.id === id ? s : {};
  const url = useBlobUrl(mine.blob);
  return { url, error: mine.error, loading: !!id && !url && !mine.error };
}
