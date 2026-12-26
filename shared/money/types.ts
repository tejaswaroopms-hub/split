/** All money is whole paise. ₹100.50 is 10050. */
export type Paise = number;
export type Id = string;
/** The scope for bills outside any group. A group's scope is its id. */
export const DIRECT = 'direct';

export type SplitMethod = 'equal' | 'exact' | 'percent' | 'shares' | 'items';

export interface LineItem {
  id: Id;
  name: string;
  price: Paise;
  qty: number;
  people: Id[];
  /** Set when this one item is not shared equally. */
  parts?: Record<Id, Paise>;
  fixed?: Id[];
}

export interface Extras {
  tax: Paise;
  tip: Paise;
  service: Paise;
  discount: Paise;
}

/** What the user typed for each split method, kept so a bill can be edited later. */
export interface SplitInput {
  exact?: Record<Id, Paise>;
  /** People whose amount was typed. Everyone else shares what is left. */
  fixed?: Id[];
  /** Leave the others alone when one amount changes. */
  manual?: boolean;
  /** Hundredths of a percent. 33.33% is 3333. */
  percent?: Record<Id, number>;
  shares?: Record<Id, number>;
  items?: LineItem[];
  extras?: Extras;
}

export interface Payer {
  id: Id;
  amount: Paise;
}

/** The parts of a bill that decide balances. */
export interface LedgerBill {
  id: Id;
  groupId: Id | null;
  payers: Payer[];
  /** In the order people were chosen. */
  participants: Id[];
  shares: Record<Id, Paise>;
  status: 'active' | 'deleted';
  /** People with an open dispute. Their part is set aside. */
  disputedBy: Id[];
  createdAt: number;
}

/** Positive reduces what `from` owes `to`; negative reduces what `to` owes `from`. */
export interface Allocation {
  scope: string;
  amount: Paise;
}

export type PaymentStatus = 'pending' | 'confirmed' | 'rejected' | 'cancelled';

export interface LedgerPayment {
  id: Id;
  from: Id;
  to: Id;
  status: PaymentStatus;
  allocations: Allocation[];
  createdAt: number;
}

/** An applied Simplify plan. */
export interface Rearrangement {
  id: Id;
  groupId: Id;
  entries: { from: Id; to: Id; amount: Paise }[];
  createdAt: number;
  undone?: boolean;
}

export interface Books {
  bills: LedgerBill[];
  payments: LedgerPayment[];
  rearrangements: Rearrangement[];
}
