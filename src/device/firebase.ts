import type { AppCheck } from 'firebase/app-check';
import type { FirebaseApp } from 'firebase/app';
import type { Auth } from 'firebase/auth';
import { loadConfig } from '../data/config';

/** Google's libraries are large, so they load only when needed. Without Firebase settings all of this stays off. */
export interface Kit { app: FirebaseApp; auth: Auth; a: typeof import('firebase/auth') }
let main: Promise<FirebaseApp | null> | null = null;
let kit: Promise<Kit | null> | null = null;
let check: Promise<{ c: AppCheck; m: typeof import('firebase/app-check') } | null> | null = null;

export function firebaseApp() {
  return (main ??= (async () => {
    const web = (await loadConfig())?.firebase;
    if (!web?.apiKey) { main = null; return null; }
    return (await import('firebase/app')).initializeApp(web);
  })().catch(() => { main = null; return null; }));
}

export function authKit() {
  return (kit ??= (async () => {
    const app = await firebaseApp();
    if (!app) { kit = null; return null; }
    const a = await import('firebase/auth');
    // Our own cookie keeps people signed in. Google's key is used once and never stored.
    const auth = a.initializeAuth(app, { persistence: a.inMemoryPersistence, popupRedirectResolver: a.browserPopupRedirectResolver });
    auth.languageCode = 'en';
    await auth.authStateReady();
    void appCheckHeader();
    return { app, auth, a };
  })().catch(() => { kit = null; return null; }));
}

/** Proof that a call comes from this app. Empty until App Check is set up. */
export async function appCheckHeader(): Promise<Record<string, string>> {
  const key = (await loadConfig())?.appCheckKey;
  if (!key) return {};
  check ??= (async () => {
    const app = await firebaseApp();
    if (!app) return null;
    const m = await import('firebase/app-check');
    return { m, c: m.initializeAppCheck(app, { provider: new m.ReCaptchaV3Provider(key), isTokenAutoRefreshEnabled: false }) };
  })().catch(() => { check = null; return null; });
  try {
    const k = await check;
    return k ? { 'x-app-check': (await k.m.getToken(k.c)).token } : {};
  } catch {
    return {};
  }
}
