import type { Messaging } from 'firebase/messaging';
import { ApiFail, send } from '../data/api';
import { loadConfig } from '../data/config';
import { idb } from '../data/idb';
import { firebaseApp } from './firebase';
import { isApple, installed } from './install';

/** Phone alerts. The app works fully without them. */
export type PushState = 'on' | 'off' | 'blocked' | 'install-first' | 'not-here';

export async function pushState(): Promise<PushState> {
  // iPhones only allow alerts once the app is on the home screen.
  if (isApple() && !installed()) return 'install-first';
  if (!('Notification' in globalThis) || !('serviceWorker' in navigator) || !('PushManager' in globalThis) || !(await loadConfig())?.vapidKey) return 'not-here';
  if (Notification.permission === 'denied') return 'blocked';
  return Notification.permission === 'granted' && (await idb.get('kv', 'push').catch(() => undefined)) ? 'on' : 'off';
}

async function messaging(): Promise<{ m: typeof import('firebase/messaging'); box: Messaging } | null> {
  const app = await firebaseApp();
  if (!app) return null;
  const m = await import('firebase/messaging');
  return (await m.isSupported()) ? { m, box: m.getMessaging(app) } : null;
}

/** Call from a tap: it asks for permission. Gives the server this phone's address for alerts. */
export async function getPushToken(): Promise<string> {
  const key = (await loadConfig())?.vapidKey;
  if (!key || !('Notification' in globalThis) || !('serviceWorker' in navigator)) throw new ApiFail('invalid', 'Alerts are not available here');
  if ((await Notification.requestPermission()) !== 'granted') throw new ApiFail('not-allowed', 'Alerts are blocked. Allow them for Split in your browser settings');
  const token = await fresh(key);
  if (!token) throw new ApiFail('invalid', 'Alerts are not available in this browser');
  return token;
}

async function fresh(key: string) {
  // Our own service worker shows the alerts. It is only there in the published app.
  const worker = await navigator.serviceWorker.getRegistration();
  const k = worker && (await messaging());
  if (!k) return null;
  const token = await k.m.getToken(k.box, { vapidKey: key, serviceWorkerRegistration: worker });
  await send('POST', '/push', { token });
  await idb.put('kv', 'push', token).catch(() => {});
  return token;
}

/** Google changes the address now and then. Call once after sign-in: it asks nothing. */
export async function renewPush() {
  const key = (await loadConfig())?.vapidKey;
  if (key && 'Notification' in globalThis && Notification.permission === 'granted' && (await idb.get('kv', 'push').catch(() => undefined))) await fresh(key).catch(() => {});
}

/** Stops alerts on this phone. */
export async function removePushToken(): Promise<void> {
  const token = await idb.get<string>('kv', 'push').catch(() => undefined);
  if (!token) return;
  await idb.del('kv', 'push').catch(() => {});
  await send('DELETE', '/push', { token }, { guest: true, timeout: 5000 }).catch(() => {});
  await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription().then(s => s?.unsubscribe()).catch(() => {});
}
