import type { Allocation, Id, Paise, Payer, PaymentStatus, SplitInput, SplitMethod } from './money/types';

/**
 * What the phone and the server say to each other. One file, so they can never disagree.
 *
 * Rules for every route
 * - Paths start with /api. JSON in, JSON out. The session cookie says who is asking; a request never names its own actor.
 * - Every change sends `changeId` (a new UUID made on the phone). Sending it again returns the first answer.
 * - Errors are { error: ApiError } with a matching HTTP status.
 */

export type ErrorCode =
  | 'signed-out' // 401
  | 'not-allowed' // 403, signed in but may not do this
  | 'waiting' // 403, signed in with Google but the owner has not approved this email yet
  | 'closed' // 403, sign-ups are closed until the privacy contact is set
  | 'not-found' // 404, also used when a record exists but you may not know about it
  | 'conflict' // 409, someone else changed it first. `latest` holds the newest version
  | 'invalid' // 422, `message` says what to fix, `field` says where
  | 'too-many' // 429
  | 'gone' // 410, a link that expired or was cancelled
  | 'server'; // 500

export interface ApiError {
  code: ErrorCode;
  /** Plain words, ready to show. */
  message: string;
  field?: string;
  latest?: unknown;
}

export interface Change { changeId: Id }

/* ---------- people ---------- */

export interface Person {
  id: Id;
  name: string;
  /** An address for <img>, never the picture itself. PATCH /me takes a data: address to set a new one. */
  photo?: string;
  /** 0 to 3, the avatar colour. */
  color: number;
  /** user: has an account. guest: added by name. deleted: account was deleted. */
  kind: 'user' | 'guest' | 'deleted';
  /** Only for people you share a bill or group with. */
  upi?: string;
  blocked?: boolean;
  /** In your own list of friends, not just someone in a shared group. */
  friend?: boolean;
  /** For a guest: you added them, so you may invite, rename or link them. */
  mine?: boolean;
}

export type Theme = 'auto' | 'light' | 'dark';
export type AlertKind = 'bills' | 'edits' | 'payments' | 'disputes' | 'groups';
export interface Settings {
  theme: Theme;
  /** Which alerts arrive on the phone. Sign-in alerts cannot be turned off. */
  push: Record<AlertKind, boolean>;
  /** Minutes after midnight, India time. null when off. */
  quiet: { from: number; to: number } | null;
}

export interface Me {
  personId: Id;
  name: string;
  email: string;
  photo?: string;
  color: number;
  upi?: string;
  setupDone: boolean;
  /** Friends who have your email can see you are on Split. */
  findable: boolean;
  /** Bill links show your UPI ID. */
  linksShowUpi: boolean;
  settings: Settings;
  /** You are the product owner and approve who may sign in. */
  owner: boolean;
}

/* ---------- groups ---------- */

export type GroupType = 'travel' | 'home' | 'party' | 'work' | 'other';
export type MemberStatus = 'invited' | 'active' | 'left' | 'removed';
/** `from` pays `to`. */
export interface Transfer { from: Id; to: Id; amount: Paise }

export interface Group {
  id: Id;
  name: string;
  type: GroupType;
  about?: string;
  ownerId: Id;
  version: number;
  archived: boolean;
  deleted: boolean;
  createdAt: number;
  members: { id: Id; status: MemberStatus }[];
  /** Who owes whom now, after netting each pair and any applied plan. */
  owes: Transfer[];
  billCount: number;
  /** Total of all active bills. */
  spent: Paise;
  /** The Simplify plan in force, if any. */
  plan?: { id: Id; transfers: Transfer[]; by: Id; at: number; canUndo: boolean };
}

/* ---------- bills ---------- */

export type Reply = 'waiting' | 'accepted' | 'review';

export interface Bill {
  id: Id;
  title: string;
  total: Paise;
  /** YYYY-MM-DD */
  date: string;
  category: string;
  note?: string;
  groupId: Id | null;
  payers: Payer[];
  /** In the order people were chosen. */
  participants: Id[];
  method: SplitMethod;
  input: SplitInput;
  shares: Record<Id, Paise>;
  replies: Record<Id, Reply>;
  status: 'active' | 'deleted';
  version: number;
  createdBy: Id;
  createdAt: number;
  updatedAt: number;
  disputes: { id: Id; by: Id; kind: 'dispute' | 'question'; state: 'open' | 'resolved'; at: number }[];
  receiptId?: Id;
  upiRef?: string;
  payee?: string;
}

export interface HistoryItem {
  id: Id;
  by: Id;
  /** created, edited, deleted, restored, accepted, disputed, asked, resolved... */
  what: string;
  reason?: string;
  /** Only the fields that changed. */
  before?: Partial<Bill>;
  after?: Partial<Bill>;
  version?: number;
  at: number;
}
export interface Comment { id: Id; by: Id; text: string; at: number; disputeId?: Id }

export interface BillDetail {
  bill: Bill;
  history: HistoryItem[];
  comments: Comment[];
  links: BillLink[];
  can: { edit: boolean; delete: boolean; reply: boolean; seeReceipt: boolean };
}

/** Everything a bill needs. The server works the shares out again and refuses a mismatch. */
export interface BillInput {
  title: string;
  total: Paise;
  date: string;
  category: string;
  note?: string;
  groupId: Id | null;
  payers: Payer[];
  participants: Id[];
  method: SplitMethod;
  input: SplitInput;
  /** What the phone previewed. */
  shares: Record<Id, Paise>;
  receiptId?: Id;
  upiRef?: string;
  payee?: string;
}

export interface BillLink {
  id: Id;
  personId: Id;
  createdAt: number;
  expiresAt: number;
  openedAt?: number;
  repliedAt?: number;
  state: 'open' | 'expired' | 'cancelled';
}

/* ---------- payments ---------- */

export interface Payment {
  id: Id;
  from: Id;
  to: Id;
  amount: Paise;
  method: 'upi' | 'cash';
  date: string;
  note?: string;
  status: PaymentStatus;
  allocations: Allocation[];
  recordedBy: Id;
  version: number;
  createdAt: number;
  decidedAt?: number;
  receiptId?: Id;
  upiRef?: string;
}
export interface PaymentDetail {
  payment: Payment;
  history: { id: Id; by: Id; what: string; reason?: string; before?: Partial<Payment>; after?: Partial<Payment>; at: number }[];
  /** Links you made for the receiver, newest first. */
  links: BillLink[];
  can: { decide: boolean; correct: boolean; cancel: boolean };
}
export interface PaymentInput {
  from: Id;
  to: Id;
  amount: Paise;
  method: 'upi' | 'cash';
  date: string;
  note?: string;
  allocations: Allocation[];
  receiptId?: Id;
  upiRef?: string;
}

/* ---------- activity ---------- */

export type ActivityKind =
  | 'bill-added' | 'bill-edited' | 'bill-deleted' | 'bill-restored' | 'bill-accepted'
  | 'dispute' | 'question' | 'comment' | 'dispute-resolved'
  | 'payment-asks' | 'payment-confirmed' | 'payment-rejected' | 'payment-changed' | 'payment-cancelled'
  | 'group-invite' | 'group-joined' | 'group-left' | 'group-changed' | 'plan-applied' | 'plan-undone'
  | 'friend-joined' | 'connect-asks' | 'access-asks' | 'new-sign-in' | 'report' | 'system';

export interface ActivityItem {
  id: Id;
  kind: ActivityKind;
  /** Someone still has to answer this. It stays until they do. */
  needsAction: boolean;
  by?: Id;
  billId?: Id;
  paymentId?: Id;
  groupId?: Id;
  /** Small facts for the sentence on screen: title, amount, share, reason, device. */
  data: Record<string, string | number | null>;
  at: number;
  read: boolean;
}

/* ---------- the main snapshot ---------- */

/** One pair in one scope ('direct' or a group id). `from` owes `to`. */
export interface Balance { scope: string; from: Id; to: Id; amount: Paise }

/** Everything Home, Splits and People need. Cached on the phone for offline reading. */
export interface Snapshot {
  rev: number;
  me: Me;
  people: Person[];
  groups: Group[];
  /** Every balance between you and someone else. Home, a person and a group all read this. */
  balances: Balance[];
  /** Payments from or to you that wait for an answer. */
  pending: Payment[];
  /** Your part of money set aside by open disputes. */
  disputed: { billId: Id; title: string; amount: Paise; direction: 'owed' | 'owe'; personId: Id; scope: string }[];
  recentBills: Bill[];
  /** This month: your share, and full total of the bills you are on, by category. */
  month: { month: string; share: Paise; total: Paise; bills: number; byCategory: { category: string; share: Paise; total: Paise }[] };
  /** Open actions, newest first. */
  actions: ActivityItem[];
  unread: number;
}

/** GET /api/changes?since=REV. Cheap: asked every few seconds while the app is on screen. */
export interface Changes { rev: number; items: { kind: 'bill' | 'payment' | 'group' | 'person' | 'activity' | 'me'; id?: Id }[]; reset?: boolean }

export interface Page<T> { items: T[]; next?: string }

/* ---------- links for friends without an account ---------- */

export interface LinkView {
  kind: 'bill' | 'payment';
  /** Who this link speaks for. */
  you: Pick<Person, 'id' | 'name' | 'color'>;
  people: Pick<Person, 'id' | 'name' | 'color' | 'photo'>[];
  groupName?: string;
  bill?: Omit<Bill, 'createdAt' | 'updatedAt' | 'upiRef'>;
  comments?: Comment[];
  /** What you owe for this bill, to whom, with their UPI ID when they allow it. */
  owe?: { to: Id; amount: Paise; upi?: string }[];
  payment?: Omit<Payment, 'upiRef'>;
  /** A payment you already said you made for this bill. */
  paid?: { to: Id; amount: Paise; status: PaymentStatus }[];
  expiresAt: number;
}

/* ---------- public settings and sign-in ---------- */

/** GET /api/config. Safe for anyone to read. No secrets. */
export interface PublicConfig {
  firebase: Record<string, string> | null;
  vapidKey?: string;
  appCheckKey?: string;
  /** Shown in the privacy note. Sign-ups stay closed while this is empty. */
  privacyContact: string | null;
  /** Local testing only. Never true on Vercel. */
  testSignIn: boolean;
}

export interface Session { id: Id; device: string; current: boolean; createdAt: number; seenAt: number }
export interface Access { email: string; emailHash: string; name?: string; status: 'allowed' | 'waiting' | 'refused'; invitedBy?: Id; at: number }

/*
 * Routes. Owner module in brackets.
 *
 * [auth]     GET  /config -> PublicConfig
 *            POST /session { idToken, inviteCode?, device } | { test: { email, name } } -> { me: Me }   (sets the cookie)
 *            DELETE /session -> {}
 *            GET  /sessions -> { sessions: Session[] }      POST /sessions/end { id? }  (no id: all others)
 *            GET  /access -> { people: Access[], limit: 100 }   POST /access { changeId, email, status }   (owner only)
 * [me]       PATCH /me { changeId, name?, photo?, color?, upi?, setupDone?, findable?, linksShowUpi?, settings? } -> { me }
 *            DELETE /me { changeId, confirm: 'DELETE' } -> {}
 *            GET  /export.csv -> text/csv
 * [people]   POST /people { changeId, name, emailHash? } -> { person }        PATCH /people/:id { changeId, name } (own guests)
 *            POST /people/:id/add { changeId } -> { person }                 (befriend someone found on Split)
 *            POST /people/match { hashes: string[] } -> { found: { hash, person: Person }[] }  (max 200, rate limited, never stored)
 *            POST /people/:id/block { changeId, on }   POST /people/:id/report { changeId, reason }
 *            POST /invites { changeId, personId?, groupId? } -> { code, url, expiresAt }
 *            GET  /invites/:code -> { fromName, groupName?, personName?, billCount }   (public, says nothing about money)
 *            POST /invites/:code/connect { changeId, accept: boolean } -> {}  (signed in: take over the guest record or not)
 * [sync]     GET  /snapshot -> Snapshot     GET /changes?since=REV -> Changes
 * [groups]   POST /groups { changeId, id, name, type, about?, memberIds } -> { group }
 *            PATCH /groups/:id { changeId, version, name?, type?, about? }    POST /groups/:id/members { changeId, add?: Id[], remove?: Id }
 *            POST /groups/:id/join|leave|archive|unarchive|delete|restore { changeId }   POST /groups/:id/owner { changeId, personId }
 * [simplify] GET  /groups/:id/simplify -> { now: Transfer[], plan: Transfer[], nets: Record<Id, Paise>, exact: boolean }
 *            POST /groups/:id/simplify { changeId, plan: Transfer[] }  (409 if balances moved)    POST /groups/:id/simplify/undo { changeId }
 * [bills]    GET  /bills?scope=direct|GROUP&person=ID&month=YYYY-MM&category=X&before=CURSOR -> Page<Bill>
 *            POST /bills { changeId, id, bill: BillInput } -> { bill }        GET /bills/:id -> BillDetail
 *            PUT  /bills/:id { changeId, version, reason, bill: BillInput } -> { bill }   (409 with latest: Bill)
 *            DELETE /bills/:id { changeId, reason? }    POST /bills/:id/restore { changeId }
 *            POST /bills/:id/reply { changeId, reply: 'accept' | 'dispute' | 'question', text?, version }
 *            POST /bills/:id/comments { changeId, text }     POST /bills/:id/resolve { changeId, disputeId, text? }
 * [payments] GET  /payments?person=ID&group=ID&before=CURSOR -> Page<Payment>   GET /payments/:id -> PaymentDetail
 *            POST /payments { changeId, id, payment: PaymentInput } -> { payment }
 *            POST /payments/:id/decide { changeId, confirm: boolean, reason? }
 *            PUT  /payments/:id { changeId, version, reason, payment: PaymentInput }   POST /payments/:id/cancel { changeId, reason }
 * [receipts] POST /receipts (image body, max 400 kB; headers x-change-id, x-upi-ref?) -> { id }     GET /receipts/:id -> image
 * [links]    POST /bills/:id/links { changeId, personId } -> { link: BillLink, url }   POST /payments/:id/links { changeId } -> same
 *            POST /links/:id/cancel { changeId }
 *            GET  /open/:code -> LinkView   (public)     GET /open/:code/receipt -> image
 *            POST /open/:code { changeId, reply: 'accept'|'dispute'|'question'|'paid'|'confirm'|'reject', text?, amount?, to?, method?, version? } -> LinkView
 * [activity] GET  /activity?filter=all|action|payments|edits&before=CURSOR -> Page<ActivityItem>   POST /activity/read { ids?: Id[] }
 *            POST /push { token }   DELETE /push { token }    GET /mutes   POST /mutes { changeId, kind, id, on }
 * [events]   POST /events { name, data? }     (crash and usage counts, no personal details)
 * [jobs]     GET  /jobs/nightly               (Vercel cron, needs CRON_SECRET)
 */
