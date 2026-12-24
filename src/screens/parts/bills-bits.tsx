import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { Bill, BillLink, Payment, Person } from '../../../shared/api';
import { fullDate, niceDate, rupees, stamp } from '../../../shared/money/format';
import type { Paise } from '../../../shared/money/types';
import { cancelLink } from '../../data/actions';
import type { Try } from '../../data/api';
import { useMe, useSave, useSnapshot, type ApiFail } from '../../data/hooks';
import { shrink } from '../../device/readReceipt';
import { category } from '../../ui/categories';
import { ActionRow, Avatar, Btn, Chip, Dialog, haptic, Icon, PickImage, Problem, Sheet, toast } from '../../ui/kit';

/* ---------- names ---------- */

export interface Names { me: string; of: (id: string) => Person; name: (id: string) => string; first: (id: string) => string; group: (id: string | null) => string }
/** Your own name is always "You". Two people with the same first name keep their full names. */
export function useNames(): Names {
  const s = useSnapshot();
  return useMemo(() => {
    const me = s?.me.personId ?? '';
    const all = new Map(s?.people.map(p => [p.id, p]));
    if (s) all.set(me, { id: me, name: 'You', photo: s.me.photo, color: s.me.color, kind: 'user', upi: s.me.upi });
    const short = (n: string) => n.trim().split(/\s+/)[0];
    const seen = new Map<string, number>();
    for (const p of all.values()) seen.set(short(p.name), (seen.get(short(p.name)) ?? 0) + 1);
    const of = (id: string): Person => all.get(id) ?? { id, name: 'Someone', color: 3, kind: 'user' };
    const first = (id: string) => { const p = of(id); return p.kind === 'deleted' || seen.get(short(p.name))! > 1 ? p.name : short(p.name); };
    return { me, of, name: id => of(id).name, first, group: id => (id ? s?.groups.find(g => g.id === id)?.name ?? 'A group' : 'No group') };
  }, [s]);
}
/** The picture of you shows your initials, not "Y". */
export function Face({ id, size }: { id: string; size?: '' | 's' | 'l' }) {
  const n = useNames();
  const me = useMe();
  const p = n.of(id);
  return <Avatar size={size} who={id === n.me && me ? { ...p, name: me.name } : p} />;
}
/** "Asha", "Asha and Ravi", "Asha, Ravi and 3 others" */
export function listed(names: string[], max = 3): string {
  const shown = names.length > max ? [...names.slice(0, max - 1), `${names.length - max + 1} others`] : names;
  return shown.length < 2 ? shown[0] ?? '' : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/** What one person paid minus their share, in words. */
export const Result = ({ v, you }: { v: Paise; you?: boolean }) => (
  <span className={`num ${v > 0 ? 'tx-o' : v < 0 ? 'tx-w' : 'tx-m'}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600, whiteSpace: 'nowrap' }}>
    <Icon n={v > 0 ? 'arrow-up-right' : v < 0 ? 'arrow-down-left' : 'check'} s={16} />{v > 0 ? `${you ? 'Get' : 'Gets'} ${rupees(v)}` : v < 0 ? `${you ? 'Owe' : 'Owes'} ${rupees(v)}` : 'Even'}
  </span>
);

/** For swipe buttons: the save's own words when it fails. */
export function useLoudSave<I, O>(action: (input: I, t: Try) => Promise<O>) {
  const why = useRef<unknown>(null);
  const save = useSave(async (i: I, t: Try) => { why.current = null; try { return await action(i, t); } catch (e) { why.current = e; throw e; } });
  const loud = async (i: I): Promise<O> => {
    const out = await save.run(i);
    if (why.current) throw why.current as ApiFail;
    return out as O;
  };
  return { ...save, loud };
}

/* ---------- receipt image ---------- */

export function AddReceipt({ onImage, note = 'Choose an image from this phone' }: { onImage: (b: Blob) => void; note?: string }) {
  const [busy, setBusy] = useState(false);
  const take = async (f: File) => {
    setBusy(true);
    try { onImage(await shrink(f)); } catch { haptic.error(); toast('That image could not be opened. Try another one', { icon: 'alert-circle' }); }
    setBusy(false);
  };
  return (
    <div className="stack s2">
      <PickImage onFile={f => void take(f)}><Icon n="paperclip" /><span><b style={{ color: 'var(--text)', fontWeight: 600 }}>{busy ? 'Opening the image' : 'Add a receipt'}</b><br />{note}</span></PickImage>
      <PickImage className="btn b3 md" camera onFile={f => void take(f)}><Icon n="camera" /><span>Take a photo</span></PickImage>
    </div>
  );
}

/* ---------- history ---------- */

const place = (v: string | null | undefined) => v || 'nothing';
type Part = Partial<Omit<Bill, 'method' | 'status'> & Omit<Payment, 'method' | 'status'>> & { method?: string };
/** What changed, in plain sentences. `before` and `after` hold only the fields that changed. */
export function changesOf(before: Part = {}, after: Part = {}, n: Names): string[] {
  const out: string[] = [];
  const has = (k: keyof Part) => k in before || k in after;
  const from = (what: string, a: string, b: string) => { if (a !== b) out.push(`${what} changed from ${a} to ${b}`); };
  if (has('title')) from('What it was for', `“${before.title}”`, `“${after.title}”`);
  if (has('total')) from('Total', rupees(before.total ?? 0), rupees(after.total ?? 0));
  if (has('amount')) from('Amount', rupees(before.amount ?? 0), rupees(after.amount ?? 0));
  if (has('date') && before.date && after.date) from('Date', fullDate(before.date), fullDate(after.date));
  if (has('category')) from('Category', category(before.category ?? '').name, category(after.category ?? '').name);
  if (has('method') && ['upi', 'cash'].includes(before.method ?? '')) from('Paid by', before.method === 'upi' ? 'UPI' : 'cash', after.method === 'upi' ? 'UPI' : 'cash');
  if (has('payers')) {
    const paid = (x: Part, id: string) => x.payers?.find(p => p.id === id)?.amount ?? 0;
    for (const id of new Set([...(before.payers ?? []), ...(after.payers ?? [])].map(p => p.id))) from(`${id === n.me ? 'What you' : `What ${n.name(id)}`} paid`, rupees(paid(before, id)), rupees(paid(after, id)));
  }
  if (has('shares')) for (const id of new Set([...Object.keys(before.shares ?? {}), ...Object.keys(after.shares ?? {})])) {
    const [a, b] = [before.shares?.[id], after.shares?.[id]];
    const whose = id === n.me ? 'Your share' : `${n.name(id)}’s share`;
    if (a === undefined) out.push(`${id === n.me ? 'You were' : `${n.name(id)} was`} added with a share of ${rupees(b ?? 0)}`);
    else if (b === undefined) out.push(`${id === n.me ? 'You were' : `${n.name(id)} was`} taken off. The share was ${rupees(a)}`);
    else from(whose, rupees(a), rupees(b));
  }
  if (has('allocations')) {
    const where = (x: Part) => (x.allocations ?? []).map(a => `${a.scope === 'direct' ? 'Direct bills' : n.group(a.scope)} ${rupees(a.amount)}`).sort().join(', ');
    from('Counted in', place(where(before)), place(where(after)));
  }
  if ((before.note ?? '') !== (after.note ?? '')) out.push(!before.note ? `Note added: “${after.note}”` : !after.note ? 'Note removed' : `Note changed from “${before.note}” to “${after.note}”`);
  if (before.receiptId !== after.receiptId) out.push(!before.receiptId ? 'Receipt added' : !after.receiptId ? 'Receipt removed' : 'Receipt replaced');
  return out;
}

export interface Step { id: string; text: string; reason?: string; changes?: string[]; at: number }
export const Steps = ({ list }: { list: Step[] }) => (
  <ul className="tl">{[...list].reverse().map(h => (
    <li key={h.id} style={{ overflowWrap: 'anywhere' }}>
      <b style={{ fontWeight: 600 }}>{h.text}</b>
      {h.changes?.map((c, i) => <span key={i} className="num" style={{ display: 'block' }}>{c}</span>)}
      {h.reason && <span className="tx-m" style={{ display: 'block' }}>“{h.reason}”</span>}
      <small>{stamp(h.at)}</small>
    </li>
  ))}</ul>
);

/** Small lines of facts under each other. */
export const Facts = ({ rows }: { rows: [string, ReactNode][] }) => (
  <dl className="card stack s2 bm" style={{ margin: 0 }}>{rows.map(([k, v]) => <div key={k} className="row between" style={{ alignItems: 'flex-start' }}><dt className="tx-m">{k}</dt><dd className="num" style={{ margin: 0, textAlign: 'right', overflowWrap: 'anywhere', minWidth: 0 }}>{v}</dd></div>)}</dl>
);

/* ---------- links for friends without an account ---------- */

export async function copyText(text: string, said = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(said, { icon: 'copy' }); } catch { toast('Copying did not work. Press and hold the link instead', { icon: 'alert-circle' }); }
}

export interface Message { to: string; text: string; url: string }
/** Split only prepares the message. The person chooses the app and presses send there. */
export function ShareSheet({ message, onClose }: { message: Message | null; onClose: () => void }) {
  const last = useRef(message);
  if (message) last.current = message;
  const m = last.current;
  const whole = m ? `${m.text} ${m.url}` : '';
  const row = (icon: 'message' | 'mail', label: string, href: string) => (
    <a className="li" style={{ paddingInline: 4, background: 'none', color: 'inherit', textDecoration: 'none' }} href={href} target="_blank" rel="noreferrer noopener" onClick={() => haptic.tap()}><Icon n={icon} /><span className="tx"><b>{label}</b></span></a>
  );
  return (
    <Sheet open={!!message} title={m ? `Send to ${m.to}` : 'Send link'} onClose={onClose}>
      {m && (
        <div className="stack s4">
          <p className="lede">Choose an app, then press send there. Anyone with this link can see and answer as {m.to}, so send it only to them. It works for 30 days.</p>
          <p className="card flat bm" style={{ overflowWrap: 'anywhere' }}>{whole}</p>
          <div>
            {row('message', 'WhatsApp', `https://wa.me/?text=${encodeURIComponent(whole)}`)}
            {row('mail', 'Email', `mailto:?subject=${encodeURIComponent('Split')}&body=${encodeURIComponent(whole)}`)}
            {!!navigator.share && <ActionRow icon="share" label="Another app" onClick={() => void navigator.share({ text: m.text, url: m.url }).catch(() => {})} />}
            <ActionRow icon="copy" label="Copy the link" onClick={() => void copyText(whole, 'Link copied')} />
          </div>
        </div>
      )}
    </Sheet>
  );
}

/** One friend without an account: whether they opened or answered their link, and a way to send or cancel it. */
export function GuestLink({ id, link, can, make, error, onCancelled }: { id: string; onCancelled?: () => void; link?: BillLink; can: boolean; error?: { message: string }; make: () => Promise<{ text: string; url: string } | undefined> }) {
  const n = useNames();
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const stop = useLoudSave(cancelLink);
  const live = link?.state === 'open';
  const send = async () => {
    setBusy(true);
    const made = await make();
    setBusy(false);
    if (made) setMessage({ to: n.first(id), ...made });
  };
  const state = !link ? null
    : link.repliedAt ? <Chip tone="owed" icon="check-circle">Answered</Chip>
      : link.state === 'cancelled' ? <Chip tone="neu" icon="x">Link cancelled</Chip>
        : link.state === 'expired' ? <Chip tone="neu" icon="clock">Link expired</Chip>
          : link.openedAt ? <Chip tone="info" icon="eye">Opened</Chip> : <Chip tone="pend" icon="clock">Not opened</Chip>;
  return (
    <div className="li" style={{ flexWrap: 'wrap' }}>
      <Face id={id} />
      <span className="tx" style={{ minWidth: 120 }}><b className="cut">{n.name(id)}</b><small>{!link ? 'Not on Split' : live ? `Link works until ${niceDate(new Date(link.expiresAt).toLocaleDateString('en-CA'))}` : 'Send a new link'}</small>{state && <span>{state}</span>}</span>
      {can && <span className="row s2" style={{ marginLeft: 'auto' }}>
        {live && <Btn size="sm" kind="" label={`Cancel the link for ${n.name(id)}`} onClick={() => setSure(true)}>Cancel</Btn>}
        <Btn size="sm" kind="b3" icon="share" busy={busy} label={`Send link to ${n.name(id)}`} onClick={() => void send()}>{live ? 'New link' : 'Send link'}</Btn>
      </span>}
      {error && <Problem error={error} />}
      <ShareSheet message={message} onClose={() => setMessage(null)} />
      <Dialog open={sure} title="Cancel this link?" text={`${n.first(id)} will not be able to open it any more. You can send a new one.`} yes="Cancel link" no="Keep it" danger onClose={() => setSure(false)} onYes={async () => { await stop.loud({ id: link!.id }); onCancelled?.(); toast('Link cancelled', { icon: 'check-circle' }); }} />
    </div>
  );
}

