import type { Me } from '../../shared/api';
import { ApiFail, newId, send, toProblem } from '../data/api';
import { become, currentAccount, forget, hold, loadSnapshot, session, tellTabs } from '../data/core';
import { idb } from '../data/idb';
import { alone, type OutboxItem } from '../data/outbox';
import { loadBook, readPeople, saveContacts, type Contact, type GooglePerson } from './contacts';
import { appCheckHeader, authKit, type Kit } from './firebase';
import { removePushToken } from './push';

export { appCheckHeader };

/** Load Google early: phones only allow its window straight after a tap. false when it is not set up or offline. */
export const prepareGoogle = (): Promise<boolean> => authKit().then(k => !!k);

const need = async () => {
  const k = await authKit();
  if (!k) throw new ApiFail('closed', navigator.onLine ? 'Google sign-in is not set up yet' : 'You are offline. Connect and try again');
  return k;
};

const why = (e: unknown) => {
  const code = (e as { code?: string }).code ?? '';
  if (code.includes('closed-by-user') || code.includes('cancelled')) return 'The Google window was closed before it finished';
  if (code.includes('popup-blocked')) return 'Your browser blocked the Google window. Allow pop-ups for Split and try again';
  if (code.includes('network')) return 'No connection to Google. Check your internet and try again';
  if (code.includes('unauthorized-domain') || code.includes('operation-not-allowed')) return 'Google sign-in is not turned on for this address yet';
  return 'Google could not sign you in. Try again';
};

async function popup(k: Kit, scopes: string[], email?: string) {
  const p = new k.a.GoogleAuthProvider();
  scopes.forEach(s => p.addScope(s));
  p.setCustomParameters(email ? { login_hint: email } : { prompt: 'select_account' });
  try {
    const r = await k.a.signInWithPopup(k.auth, p);
    return { email: r.user.email ?? '', idToken: await r.user.getIdToken(), access: k.a.GoogleAuthProvider.credentialFromResult(r)?.accessToken };
  } catch (e) {
    throw new ApiFail('server', why(e));
  } finally {
    void k.auth.signOut().catch(() => {});
  }
}

export function deviceName() {
  const u = navigator.userAgent;
  const on = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac/.test(u) ? 'Mac' : /Linux/.test(u) ? 'Linux' : 'this device';
  const by = /Edg/.test(u) ? 'Edge' : /SamsungBrowser/.test(u) ? 'Samsung Internet' : /OPR/.test(u) ? 'Opera' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /Chrome|CriOS/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : 'Browser';
  return `${by} on ${on}`;
}

/** Bills of the account on this phone that were never sent. */
export async function unsentBills(): Promise<number> {
  const id = currentAccount()?.id;
  return (await idb.all<OutboxItem>('outbox').catch(() => [])).filter(i => i.account === id).length;
}
const warn = (n: number) => new ApiFail('conflict', `${n === 1 ? '1 bill on this phone has' : `${n} bills on this phone have`} not been sent yet. If you go on, ${n === 1 ? 'it' : 'they'} will be deleted`, { field: 'unsent' });

export interface LeaveOptions {
  /** The person has read the warning and chose to delete bills that were never sent. */
  dropUnsent?: boolean;
}

async function enter(proof: { idToken: string } | { test: { email: string; name: string } }, email: string, inviteCode: string | undefined, o: LeaveOptions) {
  const old = currentAccount() ?? (await idb.get<{ id: string; email: string }>('kv', 'account').catch(() => undefined));
  const other = !!old && old.email.toLowerCase() !== email.trim().toLowerCase();
  if (other && !o.dropUnsent) {
    const n = (await idb.all<OutboxItem>('outbox').catch(() => [])).filter(i => i.account === old.id).length;
    if (n) throw warn(n);
  }
  try {
    // Held together with sending, so a waiting bill can never leave under the wrong name.
    await alone(async () => {
      const { me } = await send<{ me: Me }>('POST', '/session', { ...proof, inviteCode, device: deviceName() }, { guest: true, headers: await appCheckHeader() });
      if (old && old.id !== me.personId) await forget();
      await idb.del('kv', 'end-session').catch(() => {});
      hold(null);
      await become(me);
      session.set({ state: me.setupDone ? 'in' : 'setup' });
    });
    tellTabs('account');
    await loadSnapshot();
  } catch (e) {
    const p = toProblem(e);
    if (p.code === 'waiting' || p.code === 'closed') return hold({ state: p.code, message: p.message });
    throw p;
  }
}

const READ = ['https://www.googleapis.com/auth/contacts.readonly', 'https://www.googleapis.com/auth/contacts.other.readonly'];

/** A Google answer is good for a few minutes, so confirming the warning does not open the window again. */
let held: { idToken: string; email: string; access?: string; at: number } | null = null;

/**
 * Call straight from a tap. Afterwards useSession() says in, setup, waiting or closed.
 * The same Google window also asks for contacts. Saying no to them, or an error there, never stops the sign-in.
 * Throws ApiFail with `field: 'unsent'` when another person's unsent bills are on this phone: warn, then call again with dropUnsent.
 */
export async function signInWithGoogle(inviteCode?: string, o: LeaveOptions = {}): Promise<void> {
  if (!o.dropUnsent || !held || Date.now() - held.at > 200_000) held = { ...(await popup(await need(), READ)), at: Date.now() };
  const { idToken, email, access } = held;
  await enter({ idToken }, email, inviteCode, o);
  held = null;
  // Only for someone who was let in. It goes on in the background, so nobody waits for a long list.
  if (access && ['in', 'setup'].includes(session.get().state)) void keepContacts(access, email).catch(() => {});
}

async function keepContacts(access: string, email: string) {
  const who = currentAccount()?.id;
  const list = await fetchContacts(access, email);
  await loadBook();
  // Someone else may be signed in by now. These are not their contacts.
  if (list.length && who && currentAccount()?.id === who) saveContacts(list);
}

/** Local testing only. The server refuses it on Vercel. */
export const testSignIn = (email: string, name: string, inviteCode?: string, o: LeaveOptions = {}): Promise<void> => enter({ test: { email, name } }, email, inviteCode, o);

/** Clears everything on this phone. Throws with `field: 'unsent'` when bills would be lost. Works offline too. */
export async function signOut(o: LeaveOptions = {}): Promise<void> {
  const n = await unsentBills();
  if (n && !o.dropUnsent) throw warn(n);
  await removePushToken().catch(() => {});
  await alone(async () => {
    await send('DELETE', '/session', {}, { guest: true, timeout: 8000 }).catch(e => {
      // Offline: this phone forgets now, and the server is told next time.
      if (toProblem(e).code !== 'signed-out') return idb.put('kv', 'end-session', true).catch(() => {});
    });
    await leave();
  });
}

/** Asks for the word DELETE. Shared bills stay for the others, under "Deleted user". */
export async function deleteAccount(i: { confirm: 'DELETE' }, t = { changeId: newId() }): Promise<Record<string, never>> {
  await send('DELETE', '/me', { changeId: t.changeId, confirm: i.confirm });
  await removePushToken().catch(() => {});
  await leave();
  return {};
}

async function leave() {
  hold(null);
  await forget();
  await clearShared();
  session.set({ state: 'out' });
  tellTabs('account');
}
const clearShared = async () => { if ('caches' in globalThis) await caches.delete('split-shared').catch(() => {}); };

/** Load contacts again, or for the first time after saying no at sign-in. */
export async function readGoogleContacts(email: string): Promise<Contact[]> {
  const r = await popup(await need(), READ, email);
  if (r.email.toLowerCase() !== email.toLowerCase()) throw new ApiFail('invalid', `Choose ${email}, the account you use in Split`);
  if (!r.access) throw new ApiFail('server', 'Google did not share your contacts. Try again');
  const list = await fetchContacts(r.access, email);
  await loadBook();
  return saveContacts(list);
}

/** Google's key is used for this and not kept. The list stays on this phone. */
async function fetchContacts(access: string, email: string): Promise<Contact[]> {
  const all: GooglePerson[] = [];
  const pages = async (path: string, list: string) => {
    let next = '';
    do {
      const a = await fetch(`https://people.googleapis.com/v1/${path}&pageSize=1000${next && `&pageToken=${encodeURIComponent(next)}`}`, { headers: { Authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(20_000) })
        .catch(() => { throw new ApiFail('offline', 'Google contacts did not load. Check your internet'); });
      if (!a.ok) throw new ApiFail('server', a.status === 403 ? 'Contacts were not allowed. Try again and tick the contacts boxes' : 'Google contacts did not load. Try again');
      const page = await a.json();
      all.push(...(page[list] ?? []));
      next = page.nextPageToken ?? '';
    } while (next && all.length < 5000);
  };
  await pages('people/me/connections?personFields=names,emailAddresses,phoneNumbers', 'connections');
  // People you have emailed but never saved. Fine to go without them.
  await pages('otherContacts?readMask=names,emailAddresses,phoneNumbers', 'otherContacts').catch(() => {});
  return readPeople(all, email);
}
