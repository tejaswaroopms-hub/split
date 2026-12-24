import { importPKCS8, SignJWT } from 'jose';
import type { ActivityKind, AlertKind } from '../shared/api';
import { rupees } from '../shared/money/format';
import { onNotes, type Note } from './change';
import { config } from './config';
import { db } from './db';
import { fullSettings } from './session';

/**
 * Phone alerts through Firebase Cloud Messaging. Runs after the save, so a failed alert never undoes anything.
 * Everything here is also in Activity, so an alert that is not sent loses nothing.
 */

/** Tests replace this to see who gets what. */
export const net = { fetch: (url: string, init: RequestInit): Promise<Response> => fetch(url, { ...init, signal: AbortSignal.timeout(8000) }) };

/** Which switch in Profile turns an alert off. null: cannot be turned off. */
const SWITCH: Record<ActivityKind, AlertKind | null> = {
  'bill-added': 'bills', 'bill-accepted': 'bills',
  'bill-edited': 'edits', 'bill-deleted': 'edits', 'bill-restored': 'edits',
  dispute: 'disputes', question: 'disputes', comment: 'disputes', 'dispute-resolved': 'disputes',
  'payment-asks': 'payments', 'payment-confirmed': 'payments', 'payment-rejected': 'payments', 'payment-changed': 'payments', 'payment-cancelled': 'payments',
  'group-invite': 'groups', 'group-joined': 'groups', 'group-left': 'groups', 'group-changed': 'groups', 'plan-applied': 'groups', 'plan-undone': 'groups',
  'friend-joined': 'groups', 'connect-asks': 'groups',
  'access-asks': null, 'new-sign-in': null, report: null, system: null,
};

/** Quiet hours may run over midnight, such as 22:00 to 07:00. The start is quiet, the end is not. */
export const isQuiet = (quiet: { from: number; to: number } | null, minute: number) =>
  !!quiet && (quiet.from <= quiet.to ? minute >= quiet.from && minute < quiet.to : minute >= quiet.from || minute < quiet.to);
/** Minutes after midnight in India, which is always 5 hours 30 minutes ahead. */
export const indiaMinute = (at = Date.now()) => (Math.floor(at / 60_000) + 330) % 1440;

const short = (s: string, max = 100) => ([...s].length > max ? [...s].slice(0, max - 1).join('') + '…' : s);

/** What the alert says. `who` acted, `place` is the group's name. */
export function words(n: Pick<Note, 'kind' | 'data' | 'needsAction'>, who: string, place?: string): { title: string; body: string } {
  const d = n.data ?? {};
  const text = (k: string) => (typeof d[k] === 'string' && d[k] ? short(d[k] as string) : '');
  const money = (k: string) => (typeof d[k] === 'number' ? rupees(d[k] as number) : '');
  const bill = text('title') || 'a bill';
  const group = place || text('title') || 'a group';
  const share = money('share') && `Your share is ${money('share')}`;
  const why = text('reason');
  const amount = money('amount') || 'a payment';
  const line = (...parts: string[]) => parts.filter(Boolean).join('. ');
  switch (n.kind) {
    case 'bill-added': return { title: `${who} added ${bill}`, body: line(money('total') && `Total ${money('total')}`, share, place ? `In ${place}` : '') || 'Open Split to see it' };
    case 'bill-edited': return { title: `${who} changed ${bill}`, body: d.removed ? 'You are no longer on this bill' : line(share, why) || 'Open Split to see what changed' };
    case 'bill-deleted': return { title: `${who} deleted ${bill}`, body: why || 'It no longer counts in your balance' };
    case 'bill-restored': return { title: `${who} brought back ${bill}`, body: share || 'It counts in your balance again' };
    case 'bill-accepted': return { title: `${who} accepted ${bill}`, body: 'They agree with their share' };
    case 'dispute': return { title: `${who} does not agree with ${bill}`, body: why || 'Open Split to answer' };
    case 'question': return { title: `${who} has a question about ${bill}`, body: why || 'Open Split to answer' };
    case 'comment': return { title: `${who} wrote on ${bill}`, body: why || 'Open Split to read it' };
    case 'dispute-resolved': return { title: `${bill} is sorted out`, body: line(`${who} closed the open question`, share) };
    case 'payment-asks': return { title: `${who} recorded ${amount}`, body: 'Check that the money came, then confirm it in Split' };
    case 'payment-confirmed': return { title: `${who} confirmed ${amount}`, body: 'Your balance is updated' };
    case 'payment-rejected': return { title: `${who} has not received ${amount}`, body: why || 'Your balance has not changed' };
    case 'payment-changed': return { title: `${who} corrected a payment`, body: line(money('amount') && `It is now ${money('amount')}`, why) || 'Open Split to see it' };
    case 'payment-cancelled': return { title: `${who} cancelled ${amount}`, body: why || 'Open Split to see it' };
    case 'group-invite': return { title: `${who} invited you to ${group}`, body: 'Open Split to join' };
    case 'group-joined': return { title: `${who} joined ${group}`, body: 'You can split bills with them now' };
    case 'group-left': return { title: `${who} left ${group}`, body: 'Their old bills stay' };
    case 'group-changed':
      if (d.what === 'owner') return { title: `${group} has a new owner`, body: 'Open Split to see who' };
      if (d.what === 'removed') return { title: `${who} removed you from ${group}`, body: 'Your old bills stay' };
      return { title: `${who} changed ${group}`, body: 'Open Split to see it' };
    case 'plan-applied': return { title: `${who} simplified ${group}`, body: 'Open Split to see who pays whom now' };
    case 'plan-undone': return { title: `${who} undid Simplify in ${group}`, body: 'The earlier balances are back' };
    case 'friend-joined': return { title: `${who} is on Split`, body: d.connected ? 'They are connected to the bills you added for them' : 'You can split bills with them now' };
    case 'connect-asks': return { title: 'Are these bills yours?', body: `${who} added bills for you. Open Split to connect them` };
    case 'access-asks': return { title: `${text('name') || 'Someone'} wants to join Split`, body: 'Open Split to approve or refuse' };
    case 'new-sign-in': return { title: 'New sign-in to your account', body: line(text('device'), 'Not you? Open Split and sign that device out') };
    case 'report': return { title: `${who} reported someone`, body: 'Open Split to see it' };
    case 'system': return { title: text('title') || 'Message from Split', body: why || text('text') || 'Open Split to see it' };
  }
}

const linkFor = (n: Note) => (n.billId ? `/bill/${n.billId}` : n.paymentId ? `/payment/${n.paymentId}` : n.groupId ? `/group/${n.groupId}` : '/activity');

let pass: { token: string; until: number; for: string } | null = null;
/** Google gives a pass for an hour. Asking for one per alert would be slow. */
async function getPass(account: NonNullable<typeof config.firebaseServiceAccount>): Promise<string> {
  if (pass && pass.for === account.client_email && pass.until > Date.now()) return pass.token;
  const url = 'https://oauth2.googleapis.com/token';
  const jwt = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' }).setIssuer(account.client_email).setAudience(url).setIssuedAt().setExpirationTime('1h')
    .sign(await importPKCS8(account.private_key, 'RS256'));
  const r = await net.fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString() });
  if (!r.ok) throw new Error('no pass for alerts');
  const a = (await r.json()) as { access_token: string; expires_in: number };
  pass = { token: a.access_token, until: Date.now() + (a.expires_in - 120) * 1000, for: account.client_email };
  return pass.token;
}

export async function sendAlerts(by: string | null, notes: (Note & { id: string })[]): Promise<void> {
  const account = config.firebaseServiceAccount;
  if (!account || !notes.length) return;
  const to = [...new Set(notes.map(n => n.to))];
  const [people, tokens, mutes, places, actor] = await Promise.all([
    db.q('select id, person_id, settings from users where person_id = any($1)', [to]),
    db.q('select t.token, u.person_id from push_tokens t join users u on u.id = t.user_id join sessions s on s.id = t.session_id where u.person_id = any($1) and s.ended_at is null and s.expires_at > now()', [to]),
    // Someone you blocked is muted too.
    db.q('select person_id, target_id from mutes where person_id = any($1) union select by_person, person_id from blocks where by_person = any($1)', [to]),
    db.q('select id, name from groups where id = any($1::uuid[])', [notes.map(n => n.groupId).filter(Boolean)]),
    by ? db.one('select name from people where id = $1', [by]) : null,
  ]);
  const minute = indiaMinute();
  const wanted = notes.filter(n => {
    const user = people.find(p => p.person_id === n.to);
    if (!user) return false;
    if (n.kind === 'new-sign-in') return true;
    const settings = fullSettings(user.settings);
    const key = SWITCH[n.kind];
    return (!key || settings.push[key]) && !isQuiet(settings.quiet, minute) && !mutes.some(m => m.person_id === n.to && (m.target_id === n.groupId || m.target_id === by));
  });
  const messages = wanted.flatMap(n => {
    const said = words(n, actor?.name ?? 'Someone', places.find(g => g.id === n.groupId)?.name);
    // A newer alert about the same thing replaces the older one on the phone.
    const data = { ...said, link: linkFor(n), tag: n.billId ?? n.paymentId ?? n.groupId ?? n.id };
    return tokens.filter(t => t.person_id === n.to).map(t => ({ token: t.token as string, data }));
  });
  if (!messages.length) return;

  const key = await getPass(account);
  const dead: string[] = [];
  await Promise.all(messages.map(async message => {
    try {
      const r = await net.fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
        method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify({ message: { ...message, webpush: { headers: { TTL: '86400', Urgency: 'high' } } } }),
      });
      if (r.ok) return;
      // The app was removed from that phone, or alerts were turned off there.
      if (r.status === 404 || /UNREGISTERED|SENDER_ID_MISMATCH/.test(await r.text())) dead.push(message.token);
    } catch {
      // One phone that cannot be reached must not stop the others.
    }
  }));
  if (dead.length) await db.q('delete from push_tokens where token = any($1)', [dead]);
}

onNotes(sendAlerts);
