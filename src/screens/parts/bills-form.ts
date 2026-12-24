import type { Bill, BillInput, Group } from '../../../shared/api';
import { MAX_PAISE, rupees, today } from '../../../shared/money/format';
import { autoFill, changeShare, computeSplit, pin, sum, sumOf } from '../../../shared/money/split';
import type { Id, Paise, Payer } from '../../../shared/money/types';
import { idb } from '../../data/idb';
import type { Draft as ReceiptDraft } from '../../data/draft';
import { guessCategory } from '../../ui/categories';

/** What Add bill and Edit bill hold while someone types, and how it becomes a bill. No screens here. */
export interface Form {
  title: string;
  total: Paise;
  date: string;
  category: string;
  /** Chosen by hand, so the reason no longer changes it. */
  picked: boolean;
  place: 'direct' | 'group';
  groupId: Id | null;
  /** Who shares the cost, in the order they were chosen. */
  people: Id[];
  payers: Id[];
  /** What each payer typed, when there are several. Whoever has not typed shares the rest. */
  paid: Record<Id, Paise>;
  paidFixed: Id[];
  method: 'equal' | 'exact';
  exact: Record<Id, Paise>;
  fixed: Id[];
  /** Amounts from the saved bill. A change is spread over them instead of starting again from equal parts. */
  base?: Record<Id, Paise>;
  note: string;
  image?: Blob;
  receiptId?: Id;
  upiRef?: string;
  payee?: string;
}

export const blank = (me: Id): Form => ({
  title: '', total: 0, date: today(), category: 'other', picked: false, place: 'direct', groupId: null, people: [me], payers: [me],
  paid: {}, paidFixed: [], method: 'equal', exact: {}, fixed: [], note: '',
});

export const membersOf = (g: Group | undefined): Id[] => g?.members.filter(m => m.status === 'active' || m.status === 'invited').map(m => m.id) ?? [];

export function fromBill(b: BillInput): Form {
  return {
    title: b.title, total: b.total, date: b.date, category: b.category, picked: true, place: b.groupId ? 'group' : 'direct', groupId: b.groupId,
    people: [...b.participants], payers: b.payers.map(p => p.id), paid: Object.fromEntries(b.payers.map(p => [p.id, p.amount])), paidFixed: b.payers.length > 1 ? b.payers.map(p => p.id) : [],
    method: b.method === 'equal' ? 'equal' : 'exact', exact: {}, fixed: [], base: { ...b.shares }, note: b.note ?? '', receiptId: b.receiptId, upiRef: b.upiRef, payee: b.payee,
  };
}

/** The amount, date and shop from a receipt. Everything can still be changed. */
export function withReceipt(f: Form, r: ReceiptDraft): Form {
  const shop = r.facts.payee?.name.slice(0, 80) ?? '';
  return { ...f, total: Math.min(r.facts.amount ?? 0, MAX_PAISE), date: r.facts.date ?? f.date, title: shop, category: guessCategory(shop), image: r.image, upiRef: r.facts.ref ?? undefined, payee: shop || undefined };
}

/** Put the bill in another place, and keep whoever still fits. */
export function moveTo(f: Form, group: Group | null, me: Id): Form {
  if (!group) return { ...f, place: 'direct', groupId: null };
  const members = membersOf(group);
  const payers = f.payers.filter(p => members.includes(p));
  return { ...f, place: 'group', groupId: group.id, people: members, payers: payers.length ? payers : [me], paidFixed: [], paid: {}, method: 'equal', fixed: [] };
}

/** Taking someone off or adding them never leaves an amount behind for a person who is not there. */
export const setPeople = (f: Form, people: Id[]): Form => ({ ...f, people, fixed: f.fixed.filter(p => people.includes(p)).slice(-Math.max(0, people.length - 1)) });
/** A new payer starts everyone on an equal part. Taking one off shares their part out again. */
export const setPayers = (f: Form, payers: Id[]): Form => ({ ...f, payers, paid: {}, paidFixed: [] });

export const typePaid = (f: Form, now: Payer[], id: Id, amount: Paise): Form => ({ ...f, paid: { ...Object.fromEntries(now.map(p => [p.id, p.amount])), [id]: amount }, paidFixed: pin(f.paidFixed, id) });
/** Typing one share shares the difference among those who have not been typed. Someone always stays free to take it. */
export const typeShare = (f: Form, now: Record<Id, Paise>, id: Id, amount: Paise): Form => {
  const start = f.method === 'equal';
  return { ...f, method: 'exact', exact: { ...now, [id]: amount }, fixed: pin(start ? [] : f.fixed, id).slice(-Math.max(1, f.people.length - 1)) };
};

/**
 * Moves saved shares to a new total, new people and typed amounts, spreading each difference equally over everyone who was not typed.
 * The empty name holds money that is not with anyone yet. Null when someone would go below zero.
 */
export function spread(base: Record<Id, Paise>, total: Paise, people: Id[], typed: Record<Id, Paise>, fixed: Id[]): Record<Id, Paise> | null {
  const free = people.filter(p => !fixed.includes(p));
  const kept = Object.fromEntries(people.map(p => [p, base[p] ?? 0]));
  const gap = total - sumOf(kept);
  let now = changeShare({ ...kept, '': Math.max(0, gap) }, ['', ...free], '', Math.max(0, -gap));
  for (const p of fixed) now &&= changeShare(now, [p, ...free], p, typed[p] ?? 0);
  if (!now) return null;
  const { '': _, ...shares } = now;
  return shares;
}

export interface Sums {
  payers: Payer[];
  /** Still to assign to a payer. Below zero: too much. */
  payLeft: Paise;
  shares: Record<Id, Paise>;
  shareLeft: Paise;
  /** People who got a leftover paisa. */
  rounded: Id[];
  /** The first thing that is missing, in plain words. */
  missing?: string;
  /** Where to look for it. */
  at?: 'total' | 'title' | 'group' | 'people' | 'payers' | 'shares';
}

export function work(f: Form, me: Id): Sums {
  const { total, people } = f;
  const many = f.payers.length > 1;
  // Once every payer is typed, nothing moves by itself: what someone paid is a fact.
  const all = f.paidFixed.length === f.payers.length;
  const paid = !many ? { [f.payers[0]]: total } : all ? f.paid : autoFill(total, f.payers, f.paid, f.paidFixed).values;
  const payers = f.payers.map(id => ({ id, amount: paid[id] ?? 0 }));
  const payLeft = total - sum(payers.map(p => p.amount));

  let shares: Record<Id, Paise>;
  let shareLeft = 0;
  let rounded: Id[] = [];
  if (f.method === 'equal') ({ shares, rounded } = computeSplit('equal', total, people, {}));
  else {
    const kept = f.base && spread(f.base, total, people, f.exact, f.fixed);
    const filled = autoFill(total, people, f.exact, f.fixed);
    shares = kept || filled.values;
    shareLeft = total - sumOf(shares);
    const free = people.filter(p => !f.fixed.includes(p));
    // How much each share moved. The ones that moved by a paisa more than the others got the leftover.
    const by = (p: Id) => (kept ? shares[p] - (f.base![p] ?? 0) : shares[p]);
    const least = Math.min(...free.map(by));
    if (free.length > 1) rounded = free.filter(p => by(p) - least === 1);
  }

  const everyone = new Set([...people, ...f.payers]);
  const checks: [boolean, Sums['at'], string][] = [
    [total > 0, 'total', 'Enter the amount'],
    [total <= MAX_PAISE, 'total', `The most for one bill is ${rupees(MAX_PAISE)}`],
    [!!f.title.trim(), 'title', 'Say what the bill was for'],
    [f.place === 'direct' || !!f.groupId, 'group', 'Choose a group'],
    [people.length > 0, 'people', 'Choose who shares this bill'],
    [everyone.size > 1, 'people', 'Add someone to split with'],
    [everyone.size <= 50, 'people', 'Up to 50 people can be on a bill'],
    [f.place === 'group' || everyone.has(me), 'people', 'Include yourself, or choose yourself as a payer'],
    [f.payers.length > 0, 'payers', 'Choose who paid'],
    [payLeft >= 0, 'payers', `The amounts paid are ${rupees(payLeft)} too much`],
    [payLeft === 0, 'payers', `${rupees(payLeft)} still to assign to a payer`],
    [payers.every(p => p.amount > 0), 'payers', 'Every payer needs an amount'],
    [shareLeft >= 0, 'shares', `The shares are ${rupees(shareLeft)} too much`],
    [shareLeft === 0, 'shares', `${rupees(shareLeft)} still to share out`],
  ];
  const wrong = checks.find(c => !c[0]);
  return { payers, payLeft, shares, shareLeft, rounded, missing: wrong?.[2], at: wrong?.[1] };
}

export const toInput = (f: Form, s: Sums): BillInput => ({
  title: f.title.trim(), total: f.total, date: f.date, category: f.category, groupId: f.place === 'group' ? f.groupId : null, payers: s.payers, participants: f.people,
  method: f.method, input: f.method === 'equal' ? {} : { exact: s.shares, manual: true }, shares: s.shares,
  ...(f.note.trim() ? { note: f.note.trim() } : {}), ...(f.receiptId ? { receiptId: f.receiptId } : {}), ...(f.upiRef ? { upiRef: f.upiRef } : {}), ...(f.payee ? { payee: f.payee } : {}),
});

const amounts = (b: BillInput) => JSON.stringify([b.participants.map(p => [p, b.shares[p]]).sort(), b.payers.map(p => [p.id, p.amount]).sort()]);
/** Did anything people can see change? */
export const differs = (a: BillInput, b: BillInput, image?: Blob) =>
  !!image || amounts(a) !== amounts(b) || (['title', 'total', 'date', 'category', 'receiptId'] as const).some(k => a[k] !== b[k]) || (a.note ?? '') !== (b.note ?? '');

/* ---------- what was typed stays on this phone ---------- */

/** One unfinished bill for each place it can start from, so one never replaces another. */
export interface Kept { form: Form; me: Id; at: number; /** The bill as it was when editing began. */ was?: Bill; /** Left to make a group: where it was typed, and the groups there were. */ from?: { place: string; groups: Id[] } }
const KEEP = 30 * 86_400_000;
const keyOf = (place: string) => 'typed|' + place;
export async function readTyped(place: string, me: Id): Promise<Kept | undefined> {
  const k = await idb.get<Kept>('kv', keyOf(place)).catch(() => undefined);
  return k && k.me === me && Date.now() - k.at < KEEP ? k : undefined;
}
export const keepTyped = (place: string, k: Kept) => idb.put('kv', keyOf(place), k).catch(() => {});
/** The place for a bill that moves into a group being made right now. */
export const CARRY = 'carry';
export const dropTyped = (place: string) => idb.del('kv', keyOf(place)).catch(() => {});
