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

const { signInWithGoogle } = await import('./google');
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
