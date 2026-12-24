import { cell } from '../data/cell';

/** Living on the phone's home screen. */
interface InstallEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
const offer = cell<InstallEvent | null>(null);
const ready = cell(false);
let waiting: ServiceWorker | null = null;

if (typeof window !== 'undefined') {
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer.set(e as InstallEvent); });
  addEventListener('appinstalled', () => offer.set(null));
}

export const installed = () => matchMedia('(display-mode: standalone)').matches || !!(navigator as { standalone?: boolean }).standalone;
export const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** prompt: the browser can install it now, call install(). apple: show the "Share, Add to Home Screen" steps. */
export function useInstall(): 'prompt' | 'apple' | 'installed' | 'no' {
  const o = offer.use();
  return installed() ? 'installed' : o ? 'prompt' : isApple() ? 'apple' : 'no';
}
export async function install(): Promise<boolean> {
  const o = offer.get();
  if (!o) return false;
  await o.prompt();
  const yes = (await o.userChoice).outcome === 'accepted';
  // The browser allows each offer to be used once.
  offer.set(null);
  return yes;
}

/** True when a newer version has been downloaded. Then offer useNewVersion(). */
export const useNewVersion = () => ready.use();
/** Reload into the new version. Call when nothing is half typed. */
export function openNewVersion() {
  if (!waiting) return location.reload();
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  waiting.postMessage('use-now');
  setTimeout(() => location.reload(), 3000);
}

/** Call once at start. Only the published app has a service worker. */
export function startWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.register('/sw.js').then(r => {
    const look = (w: ServiceWorker | null) => {
      if (!w) return;
      const done = () => { if (w.state === 'installed' && navigator.serviceWorker.controller) { waiting = w; ready.set(true); } };
      done();
      w.addEventListener('statechange', done);
    };
    look(r.waiting);
    r.addEventListener('updatefound', () => look(r.installing));
    // An app left open for days still learns about new versions.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void r.update().catch(() => {}); });
  }).catch(() => {});
  // Ask the browser not to clear this app's data when space runs low.
  if (installed()) void navigator.storage?.persist?.();
}
