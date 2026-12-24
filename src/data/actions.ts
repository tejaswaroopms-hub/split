import type {
  Access, AlertKind, Bill, BillInput, BillLink, Comment, Group, GroupType, LinkView, Me, Payment, PaymentInput, Person, Session, Settings, Transfer,
} from '../../shared/api';
import { ApiFail, get, lostConnection, newTry, online, send, toProblem, type Try } from './api';
import { afterChange, saving, snapshot } from './core';
import { appCheckHeader } from '../device/firebase';
import { putInOutbox, uploadImage } from './outbox';

/**
 * One function per change. Each takes one object, and an optional Try that useSave() fills in.
 * All of them throw ApiFail with words ready to show. When one resolves, the screens are already being updated.
 */

type Answer = Record<string, unknown>;

async function change<T = Answer>(method: string, path: string, body: object, t: Try, o: { timeout?: number } = {}): Promise<T> {
  saving.set(saving.get() + 1);
  try {
    const out = await send<T & { me?: Me }>(method, path, { changeId: t.changeId, ...body }, o);
    await afterChange(out?.me);
    return out;
  } finally {
    saving.set(saving.get() - 1);
  }
}

/** An earlier try with the same record ID may have worked. Say so instead of showing a strange error. */
async function notTwice<T>(t: Try, path: string, what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (t.maybe && !lostConnection(e)) {
      const latest = await get(path).catch(() => null);
      if (latest) { await afterChange(); throw new ApiFail('conflict', `Your first try did save this ${what}. Open it to change it`, { latest }); }
    }
    throw e;
  }
}

/* ---------- groups ---------- */
export const createGroup = (i: { name: string; type: GroupType; about?: string; memberIds: string[] }, t = newTry()) => change<{ group: Group }>('POST', '/groups', { id: t.id, ...i }, t);
export const editGroup = ({ id, ...i }: { id: string; version: number; name?: string; type?: GroupType; about?: string }, t = newTry()) => change('PATCH', `/groups/${id}`, i, t);
export const addMembers = (i: { groupId: string; people: string[] }, t = newTry()) => change('POST', `/groups/${i.groupId}/members`, { add: i.people }, t);
export const removeMember = (i: { groupId: string; personId: string }, t = newTry()) => change('POST', `/groups/${i.groupId}/members`, { remove: i.personId }, t);
const groupStep = (step: string) => (i: { groupId: string }, t = newTry()) => change('POST', `/groups/${i.groupId}/${step}`, {}, t);
export const joinGroup = groupStep('join');
export const leaveGroup = groupStep('leave');
export const archiveGroup = groupStep('archive');
export const unarchiveGroup = groupStep('unarchive');
export const deleteGroup = groupStep('delete');
export const restoreGroup = groupStep('restore');
export const makeOwner = (i: { groupId: string; personId: string }, t = newTry()) => change('POST', `/groups/${i.groupId}/owner`, { personId: i.personId }, t);
export const applyPlan = (i: { groupId: string; plan: Transfer[] }, t = newTry()) => change('POST', `/groups/${i.groupId}/simplify`, { plan: i.plan }, t);
export const undoPlan = (i: { groupId: string }, t = newTry()) => change('POST', `/groups/${i.groupId}/simplify/undo`, {}, t);

/* ---------- bills ---------- */
export interface SavedBill {
  id: string;
  bill?: Bill;
  /** Kept on this phone. It is sent when there is a connection. */
  queued: boolean;
}
/** The only change that also works offline. `image` is uploaded first. A failed upload has `field: 'receipt'`. */
export async function saveBill({ bill, image }: { bill: BillInput; image?: Blob }, t = newTry()): Promise<SavedBill> {
  const later = async (maybe?: boolean): Promise<SavedBill> => {
    await putInOutbox(bill, { ...t, maybe: maybe || t.maybe }, image);
    return { id: t.id, queued: true };
  };
  if (!navigator.onLine || !online.get()) return later();
  saving.set(saving.get() + 1);
  try {
    let input = bill;
    if (image && !bill.receiptId) {
      try {
        input = { ...bill, receiptId: await uploadImage(image, t.imageId, bill.upiRef) };
      } catch (e) {
        const p = toProblem(e);
        if (lostConnection(p)) return await later();
        throw new ApiFail(p.code, p.message, { field: 'receipt' });
      }
    }
    const out = await notTwice(t, `/bills/${t.id}`, 'bill', () => send<{ bill: Bill }>('POST', '/bills', { changeId: t.changeId, id: t.id, bill: input }));
    await afterChange();
    return { id: t.id, bill: out.bill, queued: false };
  } catch (e) {
    // The answer got lost. It goes to the waiting list with the same change ID, so it is saved exactly once.
    if (lostConnection(e)) return await later(true);
    throw e;
  } finally {
    saving.set(saving.get() - 1);
  }
}
/** A 409 has the newest bill in `error.latest`. */
export async function editBill({ id, version, reason, bill, image }: { id: string; version: number; reason: string; bill: BillInput; image?: Blob }, t = newTry()) {
  const receiptId = image ? await uploadImage(image, t.imageId, bill.upiRef) : bill.receiptId;
  return change<{ bill: Bill }>('PUT', `/bills/${id}`, { version, reason, bill: { ...bill, receiptId } }, t);
}
export const deleteBill = (i: { id: string; reason?: string }, t = newTry()) => change('DELETE', `/bills/${i.id}`, { reason: i.reason }, t);
export const restoreBill = (i: { id: string }, t = newTry()) => change('POST', `/bills/${i.id}/restore`, {}, t);
export const replyToBill = ({ id, ...i }: { id: string; reply: 'accept' | 'dispute' | 'question'; text?: string; version: number }, t = newTry()) => change('POST', `/bills/${id}/reply`, i, t);
export const comment = (i: { billId: string; text: string }, t = newTry()) => change<{ comment?: Comment }>('POST', `/bills/${i.billId}/comments`, { text: i.text }, t);
export const resolve = ({ billId, ...i }: { billId: string; disputeId: string; text?: string }, t = newTry()) => change('POST', `/bills/${billId}/resolve`, i, t);

/* ---------- payments ---------- */
export async function recordPayment({ payment, image }: { payment: PaymentInput; image?: Blob }, t = newTry()) {
  const receiptId = image ? await uploadImage(image, t.imageId, payment.upiRef).catch(e => { const p = toProblem(e); throw new ApiFail(p.code, p.message, { field: 'receipt' }); }) : payment.receiptId;
  return notTwice(t, `/payments/${t.id}`, 'payment', () => change<{ payment: Payment }>('POST', '/payments', { id: t.id, payment: { ...payment, receiptId } }, t));
}
export const decidePayment = ({ id, ...i }: { id: string; confirm: boolean; reason?: string; /** The version on screen, so nobody confirms an amount that was just corrected. */ version?: number }, t = newTry()) => change('POST', `/payments/${id}/decide`, i, t);
export const correctPayment = ({ id, ...i }: { id: string; version: number; reason: string; payment: PaymentInput }, t = newTry()) => change('PUT', `/payments/${id}`, i, t);
export const cancelPayment = ({ id, ...i }: { id: string; reason: string }, t = newTry()) => change('POST', `/payments/${id}/cancel`, i, t);

/* ---------- me ---------- */
export const updateMe = (i: { name?: string; photo?: string | null; color?: number; upi?: string | null; setupDone?: boolean; findable?: boolean; linksShowUpi?: boolean; settings?: Partial<Settings> }, t = newTry()) => change<{ me: Me }>('PATCH', '/me', i, t);
export const exportUrl = '/api/export.csv';
export { deleteAccount, signOut } from '../device/google';

/* ---------- people ---------- */
export const addPerson = (i: { name: string; emailHash?: string }, t = newTry()) => change<{ person: Person }>('POST', '/people', i, t);
export const renamePerson = (i: { id: string; name: string }, t = newTry()) => change('PATCH', `/people/${i.id}`, { name: i.name }, t);
export const addFriend = (i: { id: string }, t = newTry()) => change<{ person: Person }>('POST', `/people/${i.id}/add`, {}, t);
/** Which of these fingerprints belong to people on Split? Any number: sent 200 at a time. */
export async function matchContacts(hashes: string[]): Promise<{ hash: string; person: Person }[]> {
  const found: { hash: string; person: Person }[] = [];
  for (let i = 0; i < hashes.length; i += 200) found.push(...(await send<{ found: typeof found }>('POST', '/people/match', { hashes: hashes.slice(i, i + 200) })).found);
  return found;
}
export const block = (i: { personId: string; on: boolean }, t = newTry()) => change('POST', `/people/${i.personId}/block`, { on: i.on }, t);
export const report = (i: { personId: string; reason: string }, t = newTry()) => change('POST', `/people/${i.personId}/report`, { reason: i.reason }, t);

/* ---------- invites and links ---------- */
export interface InviteInfo { fromName: string; groupName?: string; personName?: string; billCount: number }
export const createInvite = (i: { personId?: string; groupId?: string }, t = newTry()) => change<{ code: string; url: string; expiresAt: number }>('POST', '/invites', i, t);
/** Works before signing in. */
export const openInvite = (code: string) => get<InviteInfo>(`/invites/${encodeURIComponent(code)}`, { guest: true });
export const connectInvite = (i: { code: string; accept: boolean }, t = newTry()) => change('POST', `/invites/${encodeURIComponent(i.code)}/connect`, { accept: i.accept }, t);
export const makeBillLink = (i: { billId: string; personId: string }, t = newTry()) => change<{ link: BillLink; url: string }>('POST', `/bills/${i.billId}/links`, { personId: i.personId }, t);
export const makePaymentLink = (i: { paymentId: string }, t = newTry()) => change<{ link: BillLink; url: string }>('POST', `/payments/${i.paymentId}/links`, {}, t);
export const cancelLink = (i: { id: string }, t = newTry()) => change('POST', `/links/${i.id}/cancel`, {}, t);

/** The page for friends without an account. */
export const openLink = (code: string) => get<LinkView>(`/open/${encodeURIComponent(code)}`, { guest: true });
export async function answerLink({ code, ...i }: { code: string; reply: 'accept' | 'dispute' | 'question' | 'paid' | 'confirm' | 'reject'; text?: string; amount?: number; to?: string; method?: 'upi' | 'cash'; version?: number }, t = newTry()) {
  return send<LinkView>('POST', `/open/${encodeURIComponent(code)}`, { changeId: t.changeId, ...i }, { guest: true, headers: await appCheckHeader() });
}
export const linkReceiptUrl = (code: string) => `/api/open/${encodeURIComponent(code)}/receipt`;

/* ---------- access, devices, alerts ---------- */
export const setAccess = (i: { email: string; status: Access['status'] }, t = newTry()) => change('POST', '/access', i, t);
/** Without an id, signs out every other device. */
export const endSession = (i: { id?: Session['id'] }, t = newTry()) => change('POST', '/sessions/end', i, t);
export const setMute = (i: { kind: 'group' | 'person'; id: string; on: boolean }, t = newTry()) => change('POST', '/mutes', i, t);
export const readActivity = (i: { ids?: string[] }, t = newTry()) => change('POST', '/activity/read', i, t);
export const setAlerts = (push: Partial<Record<AlertKind, boolean>>, t = newTry()) => {
  const s = snapshot.get()?.me.settings;
  return updateMe({ settings: { push: { ...s?.push, ...push } as Settings['push'] } }, t);
};

/** Crash and usage counts only. Never names, amounts or text a person typed. */
export const logEvent = (name: string, data?: Record<string, string | number | boolean>) => void send('POST', '/events', { name, data }, { guest: true }).catch(() => {});
