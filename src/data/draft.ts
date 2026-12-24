import type { ReceiptFacts } from '../../shared/receipt/parse';
import { cell } from './cell';
import { onForget } from './core';
import { idb } from './idb';

/**
 * What the receipt screen hands to Add bill or Settle. One at a time. It survives a reload.
 * `use` says which of the two asked for it.
 */
export interface Draft {
  use: 'bill' | 'repayment';
  /** Already small and without hidden details. Give it to saveBill or recordPayment as `image`. */
  image?: Blob;
  /** As the person corrected them. */
  facts: Pick<ReceiptFacts, 'amount' | 'date' | 'payee' | 'ref'>;
  /** Where the person came from. */
  groupId?: string;
  personId?: string;
  at: number;
}

/** undefined while it loads, null when there is none. */
const draft = cell<Draft | null | undefined>(undefined);
let loading: Promise<void> | null = null;
const load = () => (loading ??= idb.get<Draft>('kv', 'draft').catch(() => undefined).then(d => { if (draft.get() === undefined) draft.set(d ?? null); }));

export function useDraft(): Draft | null | undefined {
  void load();
  return draft.use();
}
export async function setDraft(d: Omit<Draft, 'at'>): Promise<void> {
  const whole = { ...d, at: Date.now() };
  draft.set(whole);
  await idb.put('kv', 'draft', whole).catch(() => {});
}
/** After it was saved, or when the person throws it away. */
export async function clearDraft(): Promise<void> {
  draft.set(null);
  await idb.del('kv', 'draft').catch(() => {});
}
onForget(() => draft.set(null));
