import type { Bill, BillInput, Snapshot } from '../../shared/api';
import { ApiFail, get, newId, online, send, toProblem, type Problem, type Try } from './api';
import { cell } from './cell';
import { afterChange, currentAccount, hearTabs, onConnected, onForget, session, tellTabs } from './core';
import { idb } from './idb';
import { keepImage } from './images';

/**
 * New bills added without a connection. They wait on this phone and are sent in order.
 * Each keeps its own change ID, so sending one again can never add it twice.
 */
export interface OutboxItem {
  /** Also the ID the bill will have. */
  id: string;
  account: string;
  changeId: string;
  at: number;
  bill: BillInput;
  image?: { changeId: string; blob: Blob };
  /** refused: the server said no, for the reason in `error`. It waits for you. */
  state: 'waiting' | 'sending' | 'refused';
  error?: Pick<Problem, 'code' | 'message' | 'field'>;
  /** An earlier try may have reached the server. */
  maybe?: boolean;
}

export const outbox = cell<OutboxItem[]>([]);

/** Only one tab may touch the queue at a time. */
let queue: Promise<unknown> = Promise.resolve();
export function alone<T>(run: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request('split-outbox', run) as Promise<T>;
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}

const read = async () => (await idb.all<OutboxItem>('outbox')).filter(i => i.account === currentAccount()?.id).sort((a, b) => a.at - b.at);
/** `sending` is only shown on screen. On the phone it stays "waiting", so a closed tab never leaves one stuck. */
let sendingId = '';
export async function readOutbox() {
  const list = await read().catch(() => outbox.get());
  outbox.set(list.map(i => (i.id === sendingId ? { ...i, state: 'sending' } : i)));
}
const write = async (i: OutboxItem) => {
  await idb.put('outbox', i.id, i);
  await readOutbox();
  tellTabs('outbox');
};
const drop = async (id: string) => {
  await idb.del('outbox', id);
  await readOutbox();
  tellTabs('outbox');
};

/** Keep a new bill on this phone until it can be sent. */
export async function putInOutbox(bill: BillInput, t: Try, image?: Blob) {
  const account = currentAccount();
  if (!account) throw new ApiFail('signed-out', 'Please sign in again');
  try {
    await write({ id: t.id, account: account.id, changeId: t.changeId, at: Date.now(), bill, state: 'waiting', maybe: t.maybe, ...(image ? { image: { changeId: t.imageId, blob: image } } : {}) });
  } catch {
    throw new ApiFail('offline', 'This phone has no room to keep the bill. Connect to the internet and try again');
  }
  if (online.get()) sendSoon(3000);
}

export const uploadImage = (image: Blob, changeId: string, upiRef?: string) =>
  send<{ id: string }>('POST', '/receipts', image, { timeout: 45_000, headers: { 'x-change-id': changeId, ...(upiRef && /^\d{12}$/.test(upiRef) ? { 'x-upi-ref': upiRef } : {}) } })
    .then(r => { void keepImage(r.id, image); return r.id; });

let timer: ReturnType<typeof setTimeout> | undefined;
let wait = 0;
function sendSoon(ms: number) {
  clearTimeout(timer);
  timer = setTimeout(() => void flush(), ms);
}

let flushing = false;
let more = false;
/** Send what is waiting. Safe to call at any time, from any tab. */
export async function flush() {
  if (flushing) { more = true; return; }
  if (!currentAccount() || !['in', 'setup'].includes(session.get().state) || !navigator.onLine) return;
  flushing = true;
  let sent = false;
  try {
    await readOutbox();
    if (outbox.get().some(i => i.state !== 'refused'))
      await alone(async () => {
        // The cookie may belong to someone who signed in from another tab. Never send one person's bill as another.
        const me = (await get<Snapshot>('/snapshot')).me.personId;
        if (me !== currentAccount()?.id) return;
        for (;;) {
          const item = (await read()).find(i => i.state === 'waiting');
          if (!item) break;
          sendingId = item.id;
          await readOutbox();
          if (await sendOne(item)) sent = true;
          sendingId = '';
          await readOutbox();
        }
      });
    wait = 0;
  } catch {
    // No connection, or the server is busy. Everything still waits. Look again later.
    wait = Math.min(Math.max(wait * 2, 5000), 120_000);
    sendSoon(wait);
  } finally {
    sendingId = '';
    flushing = false;
    await readOutbox();
    if (sent) void afterChange();
    if (more) { more = false; void flush(); }
  }
}

/** True when it was saved. Throws when it is worth trying later. */
async function sendOne(i: OutboxItem): Promise<boolean> {
  try {
    let bill = i.bill;
    if (i.image && !bill.receiptId) {
      bill = { ...bill, receiptId: await uploadImage(i.image.blob, i.image.changeId, bill.upiRef) };
      i = { ...i, bill };
      await write(i);
    }
    i = { ...i, maybe: true };
    await write(i);
    await send('POST', '/bills', { changeId: i.changeId, id: i.id, bill });
    await drop(i.id);
    return true;
  } catch (x) {
    const e = toProblem(x);
    if (e.code === 'offline' || e.code === 'unsure' || e.code === 'server' || e.code === 'signed-out' || (e.code === 'too-many' && !e.field)) throw e;
    await write({ ...i, state: 'refused', maybe: false, error: { code: e.code, message: e.message, field: e.field } });
    return false;
  }
}

/** Try a refused bill again. `withoutImage` when only the picture was refused. */
export const retryItem = (id: string, o: { withoutImage?: boolean } = {}) => alone(async () => {
  const i = (await read()).find(x => x.id === id);
  if (i) await write({ ...i, state: 'waiting', error: undefined, ...(o.withoutImage ? { image: undefined } : {}) });
}).then(() => { void flush(); });

/** Save a corrected version of a bill that has not been sent. */
export const fixItem = (id: string, bill: BillInput) => alone(async () => {
  const i = (await read()).find(x => x.id === id);
  if (!i) throw new ApiFail('not-found', 'This bill was already sent. Open it from the list to edit it');
  if (i.maybe && (await isSaved(id))) { await drop(id); void afterChange(); throw new ApiFail('conflict', 'This bill was already sent. Open it from the list to edit it'); }
  await write({ ...i, bill: { ...bill, receiptId: bill.receiptId ?? i.bill.receiptId }, changeId: newId(), state: 'waiting', error: undefined, maybe: false });
}).then(() => { void flush(); });

export const removeItem = (id: string) => alone(() => drop(id));

async function isSaved(id: string) {
  try {
    await get('/bills/' + id);
    return true;
  } catch (e) {
    if (toProblem(e).code === 'not-found') return false;
    throw e;
  }
}

/** A waiting bill in the same shape as a real one, for lists. */
export interface ListedBill extends Bill { waiting?: 'waiting' | 'sending' | 'refused'; reason?: string }
export const asBill = (i: OutboxItem): ListedBill => ({
  ...i.bill, id: i.id, status: 'active', version: 0, createdBy: i.account, createdAt: i.at, updatedAt: i.at, disputes: [],
  replies: Object.fromEntries(i.bill.participants.map(p => [p, 'waiting' as const])), waiting: i.state, reason: i.error?.message,
});

onConnected(() => void flush());
onForget(() => { outbox.set([]); clearTimeout(timer); });
session.sub(() => { if (['in', 'setup'].includes(session.get().state)) void readOutbox(); });
hearTabs(m => { if (m === 'outbox') void readOutbox(); });
