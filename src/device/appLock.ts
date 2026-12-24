import { cell } from '../data/cell';
import { onForget } from '../data/core';
import { idb } from '../data/idb';
import { signOut } from './google';

/** A PIN, fingerprint or face before Split opens. It hides the screen on a shared phone. The server never hears about it. */
interface Lock { salt: string; hash: string; /** ID of the fingerprint or face key. */ bio?: string; fails: number; /** No tries before this time. */ until: number }

const lock = cell<Lock | null>(null);
const locked = cell<boolean | undefined>(undefined);
/** Seconds to wait after the 4th, 5th... wrong try. The 10th signs out. */
const WAITS = [15, 30, 60, 120, 300, 900];
export const MAX_TRIES = 10;
const RELOCK = 60_000;

const enc = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer)));
const dec = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export const canLock = () => !!globalThis.crypto?.subtle;

async function keep(l: Lock | null) {
  await (l ? idb.put('kv', 'lock', l) : idb.del('kv', 'lock'));
  lock.set(l);
}

let loading: Promise<void> | null = null;
export const loadLock = () => (loading ??= (async () => {
  const l = (await idb.get<Lock>('kv', 'lock').catch(() => undefined)) ?? null;
  lock.set(l);
  locked.set(!!l);
  let left = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') left = Date.now();
    else if (lock.get() && left && Date.now() - left > RELOCK) locked.set(true);
  });
})());

/** `locked` is undefined until it is known: show nothing private before that. */
export function useAppLock(): { on: boolean; locked: boolean | undefined; biometric: boolean; fails: number; /** Time when the next try is allowed, or 0. */ until: number } {
  void loadLock();
  const l = lock.use();
  return { on: !!l, locked: locked.use(), biometric: !!l?.bio, fails: l?.fails ?? 0, until: l?.until ?? 0 };
}
export const lockNow = () => { if (lock.get()) locked.set(true); };

export async function hashPin(pin: string, salt = enc(crypto.getRandomValues(new Uint8Array(16)))) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return { salt, hash: enc(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: dec(salt), iterations: 300_000 }, key, 256)) };
}

/** Turn the lock on, or change the PIN. 4 to 8 digits. */
export async function setPin(pin: string) {
  if (!/^\d{4,8}$/.test(pin)) throw new Error('Use 4 to 8 digits');
  await keep({ ...(await hashPin(pin)), bio: lock.get()?.bio, fails: 0, until: 0 });
  locked.set(false);
}
export async function removePin() {
  await keep(null);
  locked.set(false);
}

export type TryResult = { ok: true } | { ok: false; /** Wait until this time. */ until: number; triesLeft: number; signedOut?: boolean };
let trying: Promise<unknown> = Promise.resolve();
const once = <T>(run: () => Promise<T>): Promise<T> => {
  if (navigator.locks) return navigator.locks.request('split-lock', run) as Promise<T>;
  const next = trying.then(run, run);
  trying = next.catch(() => {});
  return next;
};

/** Every try is written down before it is checked, so closing the app or opening another tab gives no extra tries. */
export const tryPin = (pin: string): Promise<TryResult> => once(async () => {
  const l = (await idb.get<Lock>('kv', 'lock').catch(() => undefined)) ?? lock.get();
  if (!l) { locked.set(false); return { ok: true }; }
  if (Date.now() < l.until) return { ok: false, until: l.until, triesLeft: MAX_TRIES - l.fails };
  const fails = l.fails + 1;
  const wait = fails > 3 ? WAITS[Math.min(fails - 4, WAITS.length - 1)] * 1000 : 0;
  await keep({ ...l, fails, until: wait && Date.now() + wait });
  if ((await hashPin(pin, l.salt)).hash === l.hash) {
    await keep({ ...l, fails: 0, until: 0 });
    locked.set(false);
    return { ok: true };
  }
  if (fails < MAX_TRIES) return { ok: false, until: lock.get()!.until, triesLeft: MAX_TRIES - fails };
  // Bills stay on the server. This phone forgets everything, and Google sign-in opens it again.
  await signOut({ dropUnsent: true });
  return { ok: false, until: 0, triesLeft: 0, signedOut: true };
});

/** Fingerprint or face, checked by the phone itself. */
export async function canUseBiometric() {
  try {
    return !!(await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.());
  } catch {
    return false;
  }
}
/** Needs a PIN first, as the other way in. */
export async function addBiometric(name: string): Promise<boolean> {
  const l = lock.get();
  if (!l) throw new Error('Set a PIN first');
  try {
    const c = (await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: 'Split' },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: name || 'Split', displayName: name || 'Split' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      },
    })) as PublicKeyCredential | null;
    if (!c) return false;
    await keep({ ...l, bio: enc(c.rawId) });
    return true;
  } catch {
    return false;
  }
}
export const removeBiometric = async () => { const l = lock.get(); if (l) await keep({ ...l, bio: undefined }); };
/** Call from a tap. true when it unlocked. */
export async function tryBiometric(): Promise<boolean> {
  const l = lock.get();
  if (!l?.bio) return false;
  try {
    const c = (await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), userVerification: 'required', allowCredentials: [{ type: 'public-key', id: dec(l.bio), transports: ['internal'] }] } })) as PublicKeyCredential | null;
    if (!c) return false;
    // Bit 2 of the flags says the phone really checked a finger, face or PIN.
    if (!(new Uint8Array((c.response as AuthenticatorAssertionResponse).authenticatorData)[32] & 4)) return false;
    await keep({ ...l, fails: 0, until: 0 });
    locked.set(false);
    return true;
  } catch {
    return false;
  }
}

onForget(() => { lock.set(null); locked.set(false); });
