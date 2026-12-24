import { useEffect, useMemo, useRef, useState } from 'react';
import type { ActivityItem } from '../../shared/api';
import { isoDate, niceDate, rupees, stamp } from '../../shared/money/format';
import { decidePayment, joinGroup, leaveGroup, readActivity, replyToBill, setAccess } from '../data/actions';
import { ApiFail, get } from '../data/api';
import { usePages, useSave, useSnapshot } from '../data/hooks';
import type { BillDetail, Snapshot } from '../../shared/api';
import type { Try } from '../data/api';
import { go, type ScreenProps } from '../nav';
import { Avatar, Btn, Dialog, Empty, ErrorState, haptic, Head, Icon, Problem, Segmented, Skeleton, toast } from '../ui/kit';
import { useSeen, useSure } from './parts/profile-bits';
import { ICONS, inFilter, linkOf, said, type Filter } from './parts/profile-said';

/** Names for one Activity item, from what the phone already knows. */
function facts(s: Snapshot, i: ActivityItem) {
  const by = s.people.find(p => p.id === i.by);
  const place = i.groupId ? s.groups.find(g => g.id === i.groupId)?.name : undefined;
  const link = linkOf(i, { person: id => s.people.some(p => p.id === id), group: id => s.groups.some(g => g.id === id) });
  return { by, link, ...said(i, by?.name ?? 'Someone', place) };
}

/** Seen items are told to the server together, a moment later. */
function useReader() {
  const sent = useRef(new Set<string>());
  const waiting = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flush = () => {
    const ids = waiting.current.splice(0);
    if (ids.length) readActivity({ ids }).catch(() => ids.forEach(id => sent.current.delete(id)));
  };
  useEffect(() => () => { clearTimeout(timer.current); flush(); }, []);
  return (id: string) => {
    if (sent.current.has(id)) return;
    sent.current.add(id);
    waiting.current.push(id);
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 1200);
  };
}

export default function Activity({ query }: ScreenProps) {
  const snap = useSnapshot();
  const [filter, setFilter] = useState<Filter>(query.get('show') === 'action' ? 'action' : 'all');
  const list = usePages<ActivityItem>(filter === 'action' ? null : `/activity?filter=${filter}`);
  const all = useSave(readActivity);
  const seen = useReader();
  // The mark "New" stays while the page is open, although the server already knows it was seen.
  const fresh = useRef(new Set<string>());
  for (const i of list.items) if (!i.read) fresh.current.add(i.id);
  const actions = useMemo(() => snap?.actions.filter(a => inFilter(a, filter)) ?? [], [snap, filter]);
  const open = useMemo(() => new Set(snap?.actions.map(a => a.id)), [snap]);
  const recent = list.items.filter(i => !open.has(i.id));
  const days = new Map<string, ActivityItem[]>();
  for (const i of recent) { const d = isoDate(new Date(i.at)); days.set(d, [...(days.get(d) ?? []), i]); }
  // A page full of open actions shows nothing here, so look one page further.
  useEffect(() => { if (list.more && !list.loading && recent.length < 5) void list.loadMore(); }, [list, recent.length]);
  if (!snap) return <div className="pad" style={{ paddingTop: 24 }}><Skeleton kind="page" /></div>;
  const n = snap.actions.length;
  return (
    <div className="pad stack s6" style={{ paddingTop: 12 }}>
      <div className="row between" style={{ minHeight: 48 }}><h1 className="t1">Activity</h1>{snap.unread > 0 && <button type="button" className="lk" disabled={all.busy} onClick={async () => { haptic.tap(); if (await all.run({})) fresh.current.clear(); }}><Icon n="check" s={18} />Mark all as read</button>}</div>
      <Segmented id="activity" label="Show" value={filter} onChange={setFilter} options={[['all', 'All'], ['action', n ? `Action (${n})` : 'Action'], ['payments', 'Payments'], ['edits', 'Edits']]} />
      <Problem error={all.error} />
      {(actions.length > 0 || filter === 'action') && (
        <section className="stack">
          <Head>Needs action</Head>
          {actions.map(a => <Action key={a.id} item={a} snap={snap} onSeen={() => { if (!a.read) seen(a.id); }} />)}
          {!actions.length && <Empty art="done" title="Nothing needs you" text="Bills to check and payments to confirm show up here." action={<Btn kind="b3" size="md" onClick={() => setFilter('all')}>See recent updates</Btn>} />}
        </section>
      )}
      {filter !== 'action' && (
        <section className="stack s4">
          <Head>Recent updates</Head>
          {[...days].map(([d, items]) => <div key={d} className="stack s2"><h3 className="mu">{niceDate(d)}</h3><div className="lst">{items.map(i => <Row key={i.id} item={i} snap={snap} fresh={fresh.current.has(i.id)} onSeen={() => { if (!i.read) seen(i.id); }} />)}</div></div>)}
          {!recent.length && (list.loading ? <Skeleton n={4} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.reload()} />
            : <Empty art="sync" title={actions.length ? 'No other updates' : 'Nothing here yet'} text={{ payments: 'Payments between you and your friends are listed here.', edits: 'Changes to bills and groups are listed here.', all: 'New bills, payments and changes are listed here.' }[filter]} action={filter === 'payments' ? <Btn kind="b3" size="md" icon="wallet" onClick={() => go('/settle')}>Record a payment</Btn> : filter === 'edits' ? <Btn kind="b3" size="md" onClick={() => setFilter('all')}>See all updates</Btn> : !actions.length && <Btn size="md" icon="plus" onClick={() => go('/add')}>Add a bill</Btn>} />)}
          {recent.length > 0 && list.error && <ErrorState title="Older updates did not load" error={list.error} onRetry={() => void list.reload()} />}
          {recent.length > 0 && list.more && <Btn kind="b3" wide busy={list.loading} onClick={() => void list.loadMore()}>Show older updates</Btn>}
        </section>
      )}
    </div>
  );
}

const Quote = ({ children }: { children: string }) => <span style={{ display: 'block', overflowWrap: 'anywhere' }}>“{children}”</span>;

function Row({ item, snap, fresh, onSeen }: { item: ActivityItem; snap: Snapshot; fresh: boolean; onSeen: () => void }) {
  const f = facts(snap, item);
  const ref = useSeen(onSeen, !item.read);
  const inner = (
    <>
      {f.by ? <Avatar who={f.by} /> : <span className="lead"><Icon n={ICONS[item.kind]} /></span>}
      <span className="tx" style={{ overflowWrap: 'anywhere' }}><b>{f.title}</b>{f.note && <small>{f.note}</small>}{f.quote && <small><Quote>{f.quote}</Quote></small>}<small>{stamp(item.at).split(', ').at(-1)}</small></span>
      {fresh && <span className="dot" role="img" aria-label="New" />}{f.link && <Icon n="chevron" s={18} />}
    </>
  );
  return <div ref={ref}>{f.link ? <button type="button" className="li" onClick={() => { haptic.tap(); go(f.link!); }}>{inner}</button> : <div className="li">{inner}</div>}</div>;
}

/* ---------- things that wait for an answer ---------- */

/** Accepts only what was on screen. If the bill moved since, the person looks at it first. */
async function accept(i: { billId: string; me: string; share?: unknown }, t: Try) {
  const { bill } = await get<BillDetail>(`/bills/${i.billId}`);
  if (typeof i.share === 'number' && bill.shares[i.me] !== i.share) throw new ApiFail('conflict', 'This bill has changed since. Open it to see your new share');
  return replyToBill({ id: i.billId, reply: 'accept', version: bill.version }, t);
}

function Action({ item, snap, onSeen }: { item: ActivityItem; snap: Snapshot; onSeen: () => void }) {
  const f = facts(snap, item);
  const ref = useSeen(onSeen, !item.read);
  const [ask, setAsk] = useState<'' | 'got' | 'no'>('');
  const yes = useSave(accept);
  const join = useSave(joinGroup);
  const access = useSave(setAccess);
  const decide = useSure(decidePayment);
  const leave = useSure(leaveGroup);
  const { kind, data } = item;
  const pay = snap.pending.find(p => p.id === item.paymentId);
  const amount = pay?.amount ?? (typeof data.amount === 'number' ? data.amount : undefined);
  const busy = yes.busy || join.busy || access.busy;
  const said = (ok: unknown, words: string) => { if (ok) { haptic.success(); toast(words, { icon: 'check-circle' }); } else haptic.error(); };
  const email = String(data.email ?? '');
  const buttons = () => {
    if (kind === 'payment-asks' && item.paymentId) return <><Btn kind="" size="md" wide onClick={() => go(`/payment/${item.paymentId}`)}>Not received</Btn><Btn kind="b3" size="md" wide label={amount ? `I received it, ${rupees(amount)}` : undefined} onClick={() => setAsk('got')}>I received it</Btn></>;
    if (kind === 'group-invite' && item.groupId) return <><Btn kind="" size="md" wide disabled={busy} onClick={() => setAsk('no')}>No thanks</Btn><Btn kind="b3" size="md" wide busy={join.busy} onClick={async () => said(await join.run({ groupId: item.groupId! }), 'You joined the group')}>Join group</Btn></>;
    if (kind === 'access-asks' && email) return <><Btn kind="" size="md" wide disabled={busy} label={`Not now, ${data.name ?? email}`} onClick={async () => said(await access.run({ email, status: 'refused' }), 'Not let in. You can change this in People allowed')}>Not now</Btn><Btn kind="b3" size="md" wide busy={access.busy} label={`Approve ${data.name ?? email}`} onClick={async () => said(await access.run({ email, status: 'allowed' }), 'Approved. They can sign in now')}>Approve</Btn></>;
    if (['bill-added', 'bill-edited', 'dispute-resolved'].includes(kind) && item.billId) return <><Btn kind="" size="md" wide disabled={busy} label={`Open bill ${data.title ?? ''}`.trim()} onClick={() => go(f.link!)}>Open bill</Btn><Btn kind="b3" size="md" wide busy={yes.busy} label={`Accept ${data.title ?? 'this bill'}`} onClick={async () => said(await yes.run({ billId: item.billId!, me: snap.me.personId, share: data.share }), 'You accepted your share')}>Accept</Btn></>;
    return null;
  };
  const two = buttons();
  const one = !two && f.link && <Btn kind="b3" size="md" wide onClick={() => go(f.link!)}>{kind === 'dispute' || kind === 'question' ? 'Open and answer' : kind === 'connect-asks' ? 'Look at the bills' : 'Open'}</Btn>;
  const from = pay && snap.people.find(p => p.id === pay.from);
  return (
    <div ref={ref} className="card stack">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        {f.by ? <Avatar who={f.by} /> : <span className="lead"><Icon n={ICONS[kind]} /></span>}
        <span className="grow" style={{ overflowWrap: 'anywhere' }}><b className="bl">{f.title}</b>{f.note && <span className="mu" style={{ display: 'block' }}>{f.note}</span>}{f.quote && <span className="bm"><Quote>{f.quote}</Quote></span>}<span className="mu" style={{ display: 'block' }}>{stamp(item.at)}</span></span>
      </div>
      <Problem error={yes.error ?? join.error ?? access.error} />
      {two ? <div className="pair">{two}</div> : one}
      <Dialog open={ask === 'got'} title={`Did you receive ${amount ? rupees(amount) : 'this payment'}?`} text={`${from ? `From ${from.name}${pay!.method === 'upi' ? ' by UPI' : ' in cash'}. ` : ''}Check your bank or your cash first. After you confirm, the balance between you changes.`} yes="Yes, received" no="Not yet" onClose={() => setAsk('')}
        onYes={async () => { await decide({ id: item.paymentId!, confirm: true, version: pay?.version }); haptic.success(); toast('Confirmed. The balance is updated', { icon: 'check-circle' }); }} />
      <Dialog open={ask === 'no'} title="Say no to this group?" text="You will not be a member. The group owner can invite you again." yes="Say no" no="Go back" onClose={() => setAsk('')} onYes={async () => { await leave({ groupId: item.groupId! }); toast('You are not in the group', { icon: 'check-circle' }); }} />
    </div>
  );
}
