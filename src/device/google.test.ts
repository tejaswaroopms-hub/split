import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFail } from '../data/api';

const scopes: string[] = [];
const access = 'google-key';
class GoogleAuthProvider {
  addScope(s: string) { scopes.push(s); }
  setCustomParameters() {}
  static credentialFromResult = () => ({ accessToken: access });
}
const kit = { auth: { signOut: async () => {} }, a: { GoogleAuthProvider, signInWithPopup: async () => ({ user: { email: 'Tej@example.com', getIdToken: async () => 'proof' } }) } };
const send = vi.fn();

vi.stubGlobal('document', { addEventListener() {}, visibilityState: 'visible' });
vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} });
vi.mock('./firebase', () => ({ authKit: async () => kit, appCheckHeader: async () => ({}) }));
vi.mock('./push', () => ({ removePushToken: async () => {} }));
vi.mock('../data/api', async real => ({ ...(await real<typeof import('../data/api')>()), send: (...a: unknown[]) => send(...a) }));
vi.mock('../data/core', async real => ({ ...(await real<typeof import('../data/core')>()), loadSnapshot: async () => {} }));

const { resetPassword, signInWithEmail, signInWithGoogle } = await import('./google');
const { become, forget, session } = await import('../data/core');
const { idb } = await import('../data/idb');

const me = (id: string) => ({ me: { personId: id, email: `${id}@example.com`, setupDone: true } });
const names = async () => (await idb.get<{ list: { name: string }[] }>('kv', 'contacts'))?.list.map(c => c.name);
const page = (key: string, name: string, email: string) => Response.json({ [key]: [{ names: [{ displayName: name }], emailAddresses: [{ value: email }] }] });
const google = vi.fn(async (url: string, _: RequestInit) => (url.includes('otherContacts') ? page('otherContacts', 'Ravi', 'ravi@example.com') : page('connections', 'Asha', 'asha@example.com')));
const settle = () => new Promise(r => setTimeout(r, 50));

describe('Google sign-in with contacts', () => {
  beforeEach(async () => {
    await forget();
    session.set({ state: 'out' });
    scopes.length = 0;
    send.mockReset().mockResolvedValue(me('tej'));
    google.mockClear();
    vi.stubGlobal('fetch', google);
  });

  it('asks for contacts in the same window and saves them on this phone', async () => {
    await signInWithGoogle();
    expect(scopes.map(s => s.split('/').pop())).toEqual(['contacts.readonly', 'contacts.other.readonly']);
    await vi.waitFor(async () => expect(await names()).toEqual(['Asha', 'Ravi']));
    // The server gets the proof of who it is, and nothing about contacts.
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/asha|ravi|google-key/i);
  });

  it('signs in all the same when contacts were not allowed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    await signInWithGoogle();
    await settle();
    expect(session.get().state).toBe('in');
    expect(await names()).toBeUndefined();
  });

  it('reads nothing for someone who is still waiting for approval', async () => {
    send.mockRejectedValue(new ApiFail('waiting', 'Not yet'));
    await signInWithGoogle();
    await settle();
    expect(session.get().state).toBe('waiting');
    expect(google).not.toHaveBeenCalled();
  });

  it('keeps contacts from before, also ones from a file', async () => {
    await idb.put('kv', 'contacts', { at: 1, list: [{ name: 'Meera', email: 'meera@example.com' }, { name: 'Asha', email: 'asha@example.com', invited: 5 }] });
    // The same person, whose session had ended.
    await become(me('tej').me as never);
    await signInWithGoogle();
    await vi.waitFor(async () => expect(await names()).toEqual(['Asha', 'Meera', 'Ravi']));
    expect((await idb.get<{ list: { invited?: number }[] }>('kv', 'contacts'))?.list[0].invited).toBe(5);
  });

  it('drops them when someone else signed in meanwhile', async () => {
    let answer = () => {};
    vi.stubGlobal('fetch', async (url: string, o: RequestInit) => { await new Promise<void>(r => { answer = r; }); return google(url, o); });
    await signInWithGoogle();
    await forget();
    await become(me('asha').me as never);
    answer(); await settle(); answer(); await settle();
    expect(await names()).toBeUndefined();
  });
});

describe('email and password', () => {
  const a = kit.a as unknown as Record<string, unknown>;
  const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code: 'auth/' + code }));
  const user = (emailVerified: boolean) => ({ user: { email: 'tej@example.com', emailVerified, getIdToken: async () => 'proof' } });
  const mail = vi.fn(async () => {});
  beforeEach(async () => {
    await forget();
    session.set({ state: 'out' });
    send.mockReset().mockResolvedValue(me('tej'));
    mail.mockClear();
    a.sendEmailVerification = mail;
    a.signInWithEmailAndPassword = () => fail('invalid-credential');
    a.createUserWithEmailAndPassword = async () => user(false);
  });

  it('a known, confirmed email goes straight in, and the password never reaches our server', async () => {
    a.signInWithEmailAndPassword = async () => user(true);
    expect(await signInWithEmail('tej@example.com', 'long secret')).toBe('done');
    expect(session.get().state).toBe('in');
    expect(JSON.stringify(send.mock.calls)).not.toContain('long secret');
  });
  it('a new email gets a link first and is not signed in', async () => {
    expect(await signInWithEmail('tej@example.com', 'long secret')).toBe('check-email');
    expect(mail).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });
  it('continuing before opening the link says so and sends no second email', async () => {
    a.signInWithEmailAndPassword = async () => user(false);
    await expect(signInWithEmail('tej@example.com', 'long secret', undefined, { quiet: true })).rejects.toThrow('Open the link in the email first');
    expect(mail).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('explains a wrong or short password', async () => {
    a.createUserWithEmailAndPassword = () => fail('email-already-in-use');
    await expect(signInWithEmail('tej@example.com', 'long secret')).rejects.toThrow('Wrong password');
    await expect(signInWithEmail('tej@example.com', 'short')).rejects.toThrow('at least 8');
  });
  it('a reset says the same for an unknown email', async () => {
    a.sendPasswordResetEmail = () => fail('user-not-found');
    await expect(resetPassword('nobody@example.com')).resolves.toBeUndefined();
    a.sendPasswordResetEmail = () => fail('too-many-requests');
    await expect(resetPassword('nobody@example.com')).rejects.toThrow('Too many tries');
  });
});
