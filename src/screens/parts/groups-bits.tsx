import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Group, GroupType, Payment, Person, Snapshot } from '../../../shared/api';
import { niceDate, parseDate, rupees } from '../../../shared/money/format';
import { totals, type Entry } from '../../../shared/money/ledger';
import type { Id, Paise } from '../../../shared/money/types';
import type { Try } from '../../data/api';
import { addPerson, createInvite } from '../../data/actions';
import { useSave, useSnapshot, type ListedBill, type PagesQuery } from '../../data/hooks';
import { go } from '../../nav';
import { category, groupType } from '../../ui/categories';
import { Avatar, Balance, Btn, Chip, count, Empty, ErrorState, haptic, Icon, Problem, Sheet, Skeleton, StatusChip, TextField, toast, type IconName } from '../../ui/kit';

/** Small pieces shared by Home, Splits, Group, Person, Simplify and Insights. */

/* ---------- balances ---------- */

type Pair = { from: Id; to: Id; amount: Paise };
/** Balances in the shape the shared money rules read. Every sum on these screens starts here. */
const asEntries = (list: Pair[], scope: (t: Pair) => string): Entry[] => list.map(t => ({ ...t, scope: scope(t), kind: 'bill', id: '', at: 0 }));
/** Everything between you and others. */
export const bookOf = (s: Snapshot) => asEntries(s.balances, t => (t as Pair & { scope: string }).scope);
/** Everything between all members of one group. */
export const bookIn = (g: Group) => asEntries(g.owes, () => g.id);
export const isHere = (m: Group['members'][number]) => m.status === 'active' || m.status === 'invited';

/** Why this person cannot leave the group yet, in the server's order. Empty when nothing we can see stops them. */
export function whyStuck(s: Snapshot, g: Group, id: Id): string[] {
  const mine = id === s.me.personId;
  const t = totals(bookIn(g), id);
  const out: string[] = [];
  if (g.ownerId === id) out.push(mine ? 'You own this group. Make someone else the owner first.' : 'They own this group.');
  if (t.owe) out.push(`${mine ? 'You owe' : 'They owe'} ${rupees(t.owe)} in this group.`);
  if (t.owed) out.push(`${mine ? 'You are' : 'They are'} owed ${rupees(t.owed)} in this group.`);
  if (s.pending.some(p => (p.from === id || p.to === id) && p.allocations.some(a => a.scope === g.id))) out.push('A payment in this group is not confirmed yet.');
  if (s.disputed.some(d => d.scope === g.id && (mine || d.personId === id))) out.push('A bill in this group has an open dispute.');
  return out;
}

/* ---------- names ---------- */

export function useWho() {
  const s = useSnapshot();
  return useMemo(() => {
    const all = new Map(s?.people.map(p => [p.id, p]));
    const me = s?.me.personId ?? '';
    const face = (id: Id): Person => (s && id === me ? { id, name: s.me.name, photo: s.me.photo, color: s.me.color, kind: 'user' } : all.get(id) ?? { id, name: 'Someone', color: 3, kind: 'guest' });
    return { me, face, name: (id: Id) => (id === me ? 'You' : face(id).name) };
  }, [s]);
}
export const typeName = (t: GroupType) => ({ travel: 'Travel', home: 'Home & Flatmates', party: 'Party / Event', work: 'Work', other: 'Other' })[t];

/* ---------- small helpers ---------- */

/** For dialogs: the same safe saving as useSave, but it throws, so the dialog can show why. */
export function useStep<I, O>(action: (input: I, t: Try) => Promise<O>) {
  const failed = useRef<unknown>(null);
  const { run } = useSave(async (i: I, t: Try) => {
    failed.current = null;
    try { return { out: await action(i, t) }; } catch (e) { failed.current = e; throw e; }
  });
  return async (i: I) => {
    const done = await run(i);
    if (!done) throw failed.current;
    return done.out;
  };
}
/** Remember the open tab in the address, so Back returns to it. */
export const keepTab = (path: string) => history.replaceState(history.state, '', '#' + path);

/** Something new may still be on its way, so wait a moment before saying it does not exist. */
export function Missing({ title, text }: { title: string; text: string }) {
  const [late, setLate] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLate(true), 1500); return () => clearTimeout(t); }, []);
  return <div className="pad">{late ? <Empty art="search" title={title} text={text} action={<Btn kind="b3" size="md" onClick={() => go('/splits')}>Open Splits</Btn>} /> : <Skeleton kind="page" />}</div>;
}

/** The big number on a card. Long amounts get smaller letters, never fewer digits. */
export const Big = ({ v }: { v: Paise }) => { const t = rupees(v); return <div className="big num" style={t.length > 9 ? { fontSize: 30, lineHeight: '40px' } : undefined}>{t}</div>; };

/* ---------- rows ---------- */

export function PersonRow({ p, v, note, to = '/person/' + p.id }: { p: Person; v?: Paise; note?: ReactNode; to?: string }) {
  return <button type="button" className="li" onClick={() => go(to)}><Avatar who={p} /><span className="tx"><b className="cut">{p.name}</b>{note && <small>{note}</small>}</span>{v !== undefined ? <Balance v={v} /> : <Icon n="chevron" s={18} />}</button>;
}

export function GroupRow({ g, v }: { g: Group; v: Paise }) {
  const { me } = useWho();
  const n = g.members.filter(isHere).length;
  const invited = g.members.some(m => m.id === me && m.status === 'invited');
  return (
    <button type="button" className="li" onClick={() => go('/group/' + g.id)}>
      <span className="lead"><Icon n={groupType(g.type).icon} /></span>
      <span className="tx"><b className="cut">{g.name}</b><small className="cut">{typeName(g.type)}</small><small>{count(n, 'member')}</small></span>
      {invited ? <Chip tone="pend" icon="clock">Invited</Chip> : v || g.billCount ? <Balance v={v} them="you are owed" /> : <small className="tx-m" style={{ font: '500 12px/16px var(--fb)' }}>No bills yet</small>}
    </button>
  );
}

const SENDING = { waiting: ['pend', 'clock', 'Not sent yet'], sending: ['pend', 'upload', 'Sending'], refused: ['owe', 'alert-circle', 'Needs a fix'] } as const;
/** One bill. `place` is the group's name, when the list mixes groups. */
export function BillRow({ b, place }: { b: ListedBill; place?: string }) {
  const { me, name } = useWho();
  const open = b.disputes.filter(d => d.state === 'open');
  const share = b.shares[me];
  const paid = b.payers.length === 1 ? `${name(b.payers[0].id)} paid` : `${b.payers.length} people paid`;
  const chip = b.waiting ? <Chip tone={SENDING[b.waiting][0]} icon={SENDING[b.waiting][1]}>{SENDING[b.waiting][2]}</Chip>
    : b.status === 'deleted' ? <StatusChip bill="deleted" />
    : open.length ? <StatusChip reply={open.some(d => d.kind === 'dispute') ? 'dispute' : 'question'} />
    : b.replies[me] === 'review' ? <StatusChip reply="review" /> : null;
  return (
    <button type="button" className="li" onClick={() => go('/bill/' + b.id)}>
      <span className="lead"><Icon n={category(b.category).icon} /></span>
      <span className="tx">
        <b className="cut">{b.title}</b>
        <small className="cut">{niceDate(b.date)} · {paid}</small>
        {place && <small className="cut">{place}</small>}
        <small className="num">{share === undefined ? 'You are not sharing this' : `Your share ${rupees(share)}`}</small>
        {chip && <span>{chip}</span>}
      </span>
      <span className="rr"><b className="num" style={b.status === 'deleted' ? { textDecoration: 'line-through' } : undefined}><span className="sr">Total </span>{rupees(b.total)}</b></span>
    </button>
  );
}

/** One payment. With `scope`, only the part that belongs to that group. */
export function PaymentRow({ p, scope }: { p: Payment; scope?: string }) {
  const { me, name } = useWho();
  const part = scope ? Math.abs(p.allocations.find(a => a.scope === scope)?.amount ?? 0) : p.amount;
  const who = p.from === me ? `Payment to ${name(p.to)}` : p.to === me ? `Payment from ${name(p.from)}` : `${name(p.from)} to ${name(p.to)}`;
  return (
    <button type="button" className="li" onClick={() => go('/payment/' + p.id)}>
      <span className="lead"><Icon n={p.method === 'cash' ? 'cash' : 'smartphone'} /></span>
      <span className="tx"><b className="cut">{who}</b><small>{niceDate(p.date)} · {p.method === 'cash' ? 'Cash' : 'UPI'}{part !== p.amount && `, part of ${rupees(p.amount)}`}</small><span><StatusChip payment={p.status} /></span></span>
      <span className="rr"><b className="num">{rupees(part)}</b></span>
    </button>
  );
}

const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' });
export const monthTitle = (month: string) => monthName.format(parseDate(month + '-01'));

/** A list that comes in pages, with a heading for each month, and words for loading, empty and failed. */
export function MonthList<T extends { id: Id; date: string }>({ q, items = q.items, row, empty, older }: { q: PagesQuery<T>; items?: T[]; row: (t: T) => ReactNode; empty: ReactNode; older: string }) {
  if (!items.length) return q.error ? <ErrorState error={q.error} busy={q.loading} onRetry={() => void q.reload()} /> : q.loading ? <Skeleton n={4} /> : <>{empty}</>;
  const months = [...new Set(items.map(i => i.date.slice(0, 7)))];
  return (
    <div className="stack s4">
      {months.map(k => <section key={k} className="stack s2"><h2 className="mu">{monthTitle(k)}</h2><div className="lst">{items.filter(i => i.date.startsWith(k)).map(i => <div key={i.id}>{row(i)}</div>)}</div></section>)}
      {q.error && <><Problem error={q.error} /><Btn kind="b3" size="md" wide busy={q.loading} onClick={() => void q.reload()}>Try again</Btn></>}
      {q.more && !q.error && <Btn kind="b3" size="md" wide busy={q.loading} onClick={() => void q.loadMore()}>{older}</Btn>}
    </div>
  );
}

/** Plain bars: what it is, how much, and its part of the whole. */
export function Bars({ items, total }: { items: { id: string; icon: IconName; name: string; amount: Paise; note?: string }[]; total: Paise }) {
  return (
    <ul className="stack s4">
      {items.map(i => {
        const part = total ? i.amount / total : 0;
        return (
          <li key={i.id} className="stack" style={{ gap: 6 }}>
            <div className="row between wrap bm" style={{ gap: '0 12px' }}><span className="row s2"><Icon n={i.icon} s={20} />{i.name}</span><span className="num"><b>{rupees(i.amount)}</b> <span className="tx-m">{part > 0 && part < 0.01 ? 'under 1' : part > 0.99 && part < 1 ? 'over 99' : Math.round(part * 100)}%</span></span></div>
            <span className="prog" aria-hidden="true"><i style={{ width: `${part * 100}%` }} /></span>
            {i.note && <span className="mu num">{i.note}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/* ---------- adding and inviting ---------- */

export function AddFriendSheet({ open, onClose, onAdded, more }: { open: boolean; onClose: () => void; onAdded?: (p: Person) => void; more?: ReactNode }) {
  return <Sheet open={open} title="Add a friend" onClose={onClose}><AddFriend onClose={onClose} onAdded={onAdded} more={more} /></Sheet>;
}
function AddFriend({ onClose, onAdded, more }: { onClose: () => void; onAdded?: (p: Person) => void; more?: ReactNode }) {
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const add = useSave(addPerson);
  const save = async () => {
    setTried(true);
    if (!name.trim()) return haptic.error();
    const done = await add.run({ name: name.trim() });
    if (!done) return haptic.error();
    haptic.success();
    toast(`${done.person.name} added`, { icon: 'check-circle' });
    onAdded?.(done.person);
    onClose();
  };
  return (
    <form className="stack s4" noValidate onSubmit={e => { e.preventDefault(); e.stopPropagation(); void save(); }}>
      <TextField label="Friend's name" value={name} onChange={setName} maxLength={40} autoComplete="off" autoFocus enterKeyHint="done" error={tried && !name.trim() ? 'Enter a name' : undefined} help="They do not need the app. You can invite them later" />
      <Problem error={add.error} />
      <Btn type="submit" wide busy={add.busy}>Add friend</Btn>
      {more && <><div className="or">or</div>{more}</>}
    </form>
  );
}

/** Makes one invite link and offers ways to send it. The person always presses send themself. */
export function InviteSheet({ open, onClose, person, group }: { open: boolean; onClose: () => void; person?: Person; group?: Group }) {
  return <Sheet open={open} title={person ? `Invite ${person.name}` : group ? 'Invite to the group' : 'Invite a friend'} onClose={onClose}><Invite person={person} group={group} /></Sheet>;
}
function Invite({ person, group }: { person?: Person; group?: Group }) {
  const make = useSave(createInvite);
  const [url, setUrl] = useState('');
  const load = async () => { const done = await make.run({ personId: person?.id, groupId: group?.id }); if (done) setUrl(done.url); };
  useEffect(() => { void load(); }, []);
  const text = group ? `Join "${group.name}" on Split, so we both see the same bills.` : 'Join me on Split, so we both see the same bills.';
  const both = `${text} ${url}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(both); toast('Copied. Paste it in any chat', { icon: 'copy' }); } catch { toast('This browser did not allow copying. Press and hold the link instead', { icon: 'alert-circle' }); }
  };
  const share = async () => {
    try { await navigator.share({ text, url }); } catch (e) { if ((e as Error).name !== 'AbortError') void copy(); }
  };
  return (
    <div className="stack s4">
      <p className="lede">{person ? `${person.name} gets a link. When they join, they can take over the bills you added for them.` : group ? `Anyone who opens this link and signs in can join ${group.name}. Send it to one friend.` : 'Your friend gets a link to join you on Split.'}</p>
      {make.error ? <><Problem error={make.error} /><Btn kind="b3" wide busy={make.busy} onClick={() => void load()}>Try again</Btn></>
        : !url ? <Skeleton kind="card" /> : (
          <>
            <p className="card flat bm" style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{both}</p>
            <div className="stack s2">
              {'share' in navigator && <Btn wide icon="share" onClick={() => void share()}>Share the link</Btn>}
              <div className="pair">
                <a className="btn b3" href={`https://wa.me/?text=${encodeURIComponent(both)}`} target="_blank" rel="noreferrer"><Icon n="message" /><span>WhatsApp</span></a>
                <a className="btn b3" href={`mailto:?subject=${encodeURIComponent('Join me on Split')}&body=${encodeURIComponent(both)}`}><Icon n="mail" /><span>Email</span></a>
              </div>
              <Btn kind={'share' in navigator ? 'b3' : 'b1'} wide icon="copy" onClick={() => void copy()}>Copy the link</Btn>
            </div>
          </>
        )}
      <p className="mu">Nothing is sent until you press send. The link works once, for 30 days. Someone new to Split may have to wait for approval.</p>
    </div>
  );
}
