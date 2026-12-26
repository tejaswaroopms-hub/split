/** What another app shared into Split. sw.template.js leaves it in this cache. */
const CACHE = 'split-shared';
const DAY = 86_400_000;
export interface Shared { image?: Blob; text: string; /** How many images were shared. Only the first is used. */ images: number; /** Files that are not images, such as a PDF. */ others: number }

/** Look without removing it, so a reload half way loses nothing. Call clearShared() when it was used. */
export async function readShared(): Promise<Shared | null> {
  if (!('caches' in window)) return null;
  try {
    if (!(await caches.has(CACHE))) return null;
    const cache = await caches.open(CACHE);
    const info = await (await cache.match('/shared-info'))?.json();
    if (!info || Date.now() - info.at > DAY) { await clearShared(); return null; }
    const image = await (await cache.match('/shared-image'))?.blob();
    return { image, text: info.text ?? '', images: info.images ?? 0, others: info.others ?? 0 };
  } catch {
    return null;
  }
}
/** Something waits: after sign-in, go to /receipt?shared=1. Also throws away what is older than a day. */
export const hasShared = () => readShared().then(s => !!s && !!(s.image || s.text));
export async function clearShared() {
  if ('caches' in window) await caches.delete(CACHE).catch(() => {});
}

