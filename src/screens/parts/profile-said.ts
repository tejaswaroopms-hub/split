import type { ActivityItem, ActivityKind } from '../../../shared/api';
import { rupees } from '../../../shared/money/format';
import type { IconName } from '../../ui/kit';

/** Activity in plain words. Pure, so it is easy to check: see profile-said.test.ts. */

export type Filter = 'all' | 'action' | 'payments' | 'edits';
/** The same groups as the server uses in GET /activity. */
export const IN: Record<'payments' | 'edits', ActivityKind[]> = {
  payments: ['payment-asks', 'payment-confirmed', 'payment-rejected', 'payment-changed', 'payment-cancelled'],
  edits: ['bill-edited', 'bill-deleted', 'bill-restored', 'group-changed', 'plan-applied', 'plan-undone'],
};
export const inFilter = (i: Pick<ActivityItem, 'kind'>, f: Filter) => f === 'all' || f === 'action' || IN[f].includes(i.kind);

export const ICONS: Record<ActivityKind, IconName> = {
  'bill-added': 'receipt', 'bill-edited': 'edit', 'bill-deleted': 'trash', 'bill-restored': 'undo', 'bill-accepted': 'check-circle',
  dispute: 'alert-circle', question: 'help', comment: 'message', 'dispute-resolved': 'check-circle',
  'payment-asks': 'handshake', 'payment-confirmed': 'check-circle', 'payment-rejected': 'x-circle', 'payment-changed': 'edit', 'payment-cancelled': 'x',
  'group-invite': 'users', 'group-joined': 'users', 'group-left': 'log-out', 'group-changed': 'users', 'plan-applied': 'sparkle', 'plan-undone': 'undo',
  'friend-joined': 'user-plus', 'connect-asks': 'link', 'access-asks': 'user-plus', 'new-sign-in': 'smartphone', report: 'flag', system: 'info',
};

export interface Said { title: string; /** Amounts and what it means for you. */ note?: string; /** What the other person wrote. */ quote?: string }

/** `who` acted, `place` is the group's name when we know it. */
export function said(i: Pick<ActivityItem, 'kind' | 'data' | 'needsAction'>, who: string, place?: string): Said {
  const d = i.data ?? {};
  const text = (k: string) => (typeof d[k] === 'string' && d[k] ? (d[k] as string) : undefined);
  const money = (k: string) => (typeof d[k] === 'number' ? rupees(d[k] as number) : undefined);
  const line = (...parts: (string | undefined | false)[]) => parts.filter(Boolean).join(' · ') || undefined;
  const bill = text('title') ?? 'a bill';
  const group = place ?? text('title') ?? 'a group';
  const share = money('share');
  const total = money('total');
  const mine = share && `Your share is ${share}${total ? ` of ${total}` : ''}`;
  const amount = money('amount') ?? 'a payment';
  const quote = text('reason');
  const inside = place && `In ${place}`;
  switch (i.kind) {
    case 'bill-added': return { title: `${who} added ${bill}`, note: line(mine ?? (d.watching ? total && `${total} in total. You are not on this bill` : undefined), inside), quote };
    case 'bill-edited': {
      if (d.removed) return { title: `${who} took you off ${bill}`, note: 'It no longer counts for you', quote };
      const before = money('before');
      return { title: `${who} changed ${bill}`, note: line(before && share && d.before !== d.share ? `Your share was ${before}. Now it is ${share}` : mine, inside), quote };
    }
    case 'bill-deleted': return { title: `${who} deleted ${bill}`, note: line('It no longer counts in your balance', inside), quote };
    case 'bill-restored': return { title: `${who} brought back ${bill}`, note: line(mine ?? 'It counts in your balance again', inside), quote };
    case 'bill-accepted': return { title: `${who} accepted ${bill}`, note: line(share && `Their share is ${share}`, inside) };
    case 'dispute': return { title: `${who} disputed ${bill}`, note: line(share && `Their share of ${share} is set aside until this is sorted out`, inside), quote };
    case 'question': return { title: `${who} has a question about ${bill}`, note: inside, quote };
    case 'comment': return { title: `${who} wrote on ${bill}`, note: inside, quote };
    case 'dispute-resolved': return i.needsAction
      ? { title: `${who} answered you about ${bill}`, note: line(mine ? `${mine}, and it counts again` : 'It counts again', inside), quote }
      : { title: `${bill} is sorted out`, note: line(`Closed by ${who}`, inside), quote };
    case 'payment-asks': return { title: `${who} says they paid you ${amount === 'a payment' ? 'back' : amount}`, note: line('Your balance changes only after you confirm', inside), quote };
    case 'payment-confirmed': return { title: `${who} confirmed ${amount}`, note: line('The balance is updated', inside), quote };
    case 'payment-rejected': return { title: `${who} has not received ${amount}`, note: line('The balance has not changed', inside), quote };
    case 'payment-changed': return { title: `${who} corrected a payment`, note: line(money('amount') && `It is now ${money('amount')}`, inside), quote };
    case 'payment-cancelled': return { title: `${who} cancelled a payment${money('amount') ? ` of ${money('amount')}` : ''}`, note: inside, quote };
    case 'group-invite': return { title: `${who} invited you to ${group}`, note: 'Join to share bills there' };
    case 'group-joined': return { title: `${who} joined ${group}` };
    case 'group-left': return { title: `${who} left ${group}`, note: 'Their old bills stay' };
    case 'group-changed': {
      const what = text('what');
      if (what === 'owner') return { title: `${group} has a new owner` };
      if (what === 'removed') return { title: `${who} removed you from ${group}`, note: 'Your old bills stay' };
      if (what && ['archived', 'unarchived', 'deleted', 'restored'].includes(what)) return { title: `${who} ${{ archived: 'archived', unarchived: 'reopened', deleted: 'deleted', restored: 'brought back' }[what]} ${group}` };
      return { title: `${who} changed the details of ${group}` };
    }
    case 'plan-applied': return { title: `${who} simplified ${group}`, note: 'See who pays whom now' };
    case 'plan-undone': return { title: `${who} undid Simplify in ${group}`, note: 'The earlier balances are back' };
    case 'friend-joined': return { title: `${who} is on Split now`, note: d.connected ? 'The bills you added for them are connected' : 'You can split bills with them' };
    case 'connect-asks': return { title: `Are you on ${who}’s bills?`, note: `${who} added bills for you before you joined` };
    case 'access-asks': return { title: `${text('name') ?? 'Someone'} wants to join Split`, note: text('email') };
    case 'new-sign-in': return { title: 'New sign-in to your account', note: `${text('device') ?? 'Another device'}. Was this you?` };
    case 'report': return { title: `${who} reported ${text('name') ?? 'someone'}`, quote };
    case 'system': return { title: text('title') ?? 'A message from Split', note: text('text'), quote };
  }
}

/** Which screen shows more. Nothing when there is none to open. */
export function linkOf(i: ActivityItem, knows: { person: (id: string) => boolean; group: (id: string) => boolean }): string | undefined {
  if (i.kind === 'access-asks') return '/access';
  if (i.kind === 'new-sign-in') return '/security';
  if (i.kind === 'bill-edited' && i.data.removed) return undefined;
  if (i.kind === 'connect-asks' && typeof i.data.code === 'string') return `/invite/${i.data.code}`;
  if (i.billId) return `/bill/${i.billId}`;
  if (i.paymentId) return `/payment/${i.paymentId}`;
  if (i.groupId) return knows.group(i.groupId) ? `/group/${i.groupId}` : undefined;
  const who = i.kind === 'report' ? i.data.personId : i.by;
  return typeof who === 'string' && knows.person(who) ? `/person/${who}` : undefined;
}
