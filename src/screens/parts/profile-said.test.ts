import { describe, expect, it } from 'vitest';
import type { ActivityItem, ActivityKind } from '../../../shared/api';
import { ICONS, inFilter, linkOf, said } from './profile-said';

const say = (kind: ActivityKind, data: ActivityItem['data'] = {}, needsAction = false) => said({ kind, data, needsAction }, 'Asha', 'Goa Trip');

describe('Activity in plain words', () => {
  it('has a sentence with a name in it for every kind, even without facts', () => {
    for (const k of Object.keys(ICONS) as ActivityKind[]) {
      const { title, note } = say(k);
      expect(title, k).toMatch(/\S/);
      expect(title + (note ?? ''), k).not.toMatch(/undefined|null|NaN|Room/);
    }
  });
  it('says what happened to your share', () => {
    expect(say('bill-added', { title: 'Dinner', total: 200000, share: 50000 })).toMatchObject({ title: 'Asha added Dinner', note: 'Your share is ₹500 of ₹2,000 · In Goa Trip' });
    expect(say('bill-edited', { title: 'Dinner', share: 60000, before: 50000, reason: 'Ravi left early' })).toEqual({ title: 'Asha changed Dinner', note: 'Your share was ₹500. Now it is ₹600 · In Goa Trip', quote: 'Ravi left early' });
    expect(say('bill-edited', { title: 'Dinner', removed: 1 }).title).toBe('Asha took you off Dinner');
  });
  it('never calls a payment done before it is confirmed', () => {
    expect(say('payment-asks', { amount: 50000 }, true)).toMatchObject({ title: 'Asha says they paid you ₹500', note: 'Your balance changes only after you confirm · In Goa Trip' });
  });
  it('opens the right screen, and none when there is nothing to see', () => {
    const at = (x: Partial<ActivityItem>) => linkOf({ id: '1', kind: 'comment', needsAction: false, data: {}, at: 0, read: true, ...x }, { person: id => id === 'p', group: id => id === 'g' });
    expect(at({ billId: 'b', groupId: 'g' })).toBe('/bill/b');
    expect(at({ kind: 'bill-edited', billId: 'b', data: { removed: 1 } })).toBeUndefined();
    expect(at({ kind: 'payment-asks', paymentId: 'x', groupId: 'g' })).toBe('/payment/x');
    expect(at({ kind: 'group-changed', groupId: 'left' })).toBeUndefined();
    expect(at({ kind: 'friend-joined', by: 'p' })).toBe('/person/p');
    expect(at({ kind: 'new-sign-in' })).toBe('/security');
    expect(at({ kind: 'access-asks' })).toBe('/access');
  });
  it('filters like the server', () => {
    expect(inFilter({ kind: 'payment-asks' }, 'payments')).toBe(true);
    expect(inFilter({ kind: 'payment-asks' }, 'edits')).toBe(false);
    expect(inFilter({ kind: 'comment' }, 'all')).toBe(true);
  });
});
