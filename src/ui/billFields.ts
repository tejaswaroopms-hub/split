import type { BillInput } from '../../shared/api';
import { fullDate, rupees } from '../../shared/money/format';
import { category } from './categories';
import type { ConflictField } from './overlay';

const METHODS = { equal: 'Equally', exact: 'Exact amounts', percent: 'By percent', shares: 'By shares', items: 'By item' };
/** What to compare when two people changed the same bill, for ConflictSheet. A Bill fits too. */
export function billFields(versions: BillInput[], nameOf: (id: string) => string, groupOf: (id: string) => string): ConflictField<BillInput>[] {
  const people = [...new Set(versions.flatMap(b => b.participants))];
  return [
    { label: 'What it was for', show: b => b.title },
    { label: 'Total', show: b => rupees(b.total) },
    { label: 'Date', show: b => fullDate(b.date) },
    { label: 'Paid by', show: b => b.payers.map(p => `${nameOf(p.id)} ${rupees(p.amount)}`).sort().join(', ') },
    { label: 'Split', show: b => METHODS[b.method] },
    ...people.map(id => ({ label: `Share for ${nameOf(id)}`, show: (b: BillInput) => (b.participants.includes(id) ? rupees(b.shares[id] ?? 0) : 'Not on the bill') })),
    { label: 'Group', show: b => (b.groupId ? groupOf(b.groupId) : 'No group') },
    { label: 'Category', show: b => category(b.category).name },
    { label: 'Note', show: b => b.note ?? '' },
    { label: 'Receipt', show: b => (b.receiptId ? 'Added' : '') },
  ];
}
