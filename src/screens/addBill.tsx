import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { Bill, BillDetail, BillInput, Group } from '../../shared/api';
import { fullDate, niceDate, rupees } from '../../shared/money/format';
import { billNets } from '../../shared/money/ledger';
import { editBill, saveBill } from '../data/actions';
import { clearDraft, useDraft } from '../data/draft';
import { useBlobUrl, useOutbox, useQuery, useReceipt, useSave, useSnapshot, useSync } from '../data/hooks';
import { back, go, type ScreenProps } from '../nav';
import { billFields } from '../ui/billFields';
import { categories, category, groupType, guessCategory } from '../ui/categories';
import { ActionRow, Banner, Bar, Btn, ConflictSheet, count, D3, d3For, DateSheet, Empty, ErrorState, Field, haptic, Icon, MoneyInput, Problem, ReceiptRow, Segmented, Sheet, Skeleton, TextArea, TextField, Tiles, toast } from '../ui/kit';
import { AddReceipt, changesOf, Face, Result, useNames } from './parts/bills-bits';
import { blank, CARRY, differs, dropTyped, fromBill, keepTyped, moveTo, readTyped, setPayers, setPeople, toInput, typePaid, typeShare, withReceipt, work, type Form, type Kept, type Sums } from './parts/bills-form';
import { PeopleSheet, usePool } from './parts/bills-people';

/** Add bill, Edit bill, and fixing a bill that still waits on this phone. */
export default function AddBill({ id, parts, query }: ScreenProps) {
  return parts[0] === 'bill' ? <Change id={id} /> : <New query={query} />;
}

const Wait = ({ title }: { title: string }) => <><Bar closeIcon title={title} /><div className="pad" style={{ paddingTop: 12 }}><Skeleton kind="page" /></div></>;

function New({ query }: { query: URLSearchParams }) {
  const snap = useSnapshot();
  const draft = useDraft();
  const [start, setStart] = useState<{ place: string; fresh: Form; kept?: Kept } | null>(null);
  const receipt = query.has('receipt');
  const ready = !!snap && draft !== undefined;
  useEffect(() => {
    if (!ready || start) return;
    const me = snap.me.personId;
    const from = receipt && draft?.use === 'bill' ? draft : null;
    const groupId = query.get('group') ?? from?.groupId;
    const personId = query.get('person') ?? from?.personId;
    const group = snap.groups.find(g => g.id === groupId && !g.archived && !g.deleted);
    let fresh = blank(me);
    if (group) fresh = moveTo(fresh, group, me);
    else if (snap.people.some(p => p.id === personId)) fresh = { ...fresh, people: [me, personId!] };
    if (from) fresh = withReceipt(fresh, from);
    else if (receipt) toast('That receipt is no longer on this phone', { icon: 'info' });
    const place = from ? `receipt ${from.at}` : group ? `group ${group.id}` : personId ? `person ${personId}` : 'new';
    void Promise.all([readTyped(place, me), readTyped(CARRY, me)]).then(([kept, carry]) => {
      void dropTyped(CARRY);
      if (group && carry?.from && !carry.from.groups.includes(group.id)) {
        // Back from making this group: the bill, with its receipt, moves into it.
        kept = { form: moveTo(carry.form, group, me), me, at: Date.now() };
        void dropTyped(carry.from.place);
        if (carry.from.place.startsWith('receipt')) void clearDraft();
      }
      // A group or person may be gone since this was typed.
      const known = (p: string) => p === me || snap.people.some(x => x.id === p);
      if (kept) {
        const f = kept.form;
        const there = !f.groupId || snap.groups.some(g => g.id === f.groupId && !g.archived && !g.deleted);
        kept = { ...kept, form: { ...f, groupId: there ? f.groupId : null, people: f.people.filter(known), payers: f.payers.filter(known) } };
      }
      setStart({ place, fresh, kept });
    });
  }, [ready]);
  if (!start) return <Wait title="Add bill" />;
  return <Edit key={start.place} mode="new" {...start} />;
}

function Change({ id }: { id: string }) {
  const snap = useSnapshot();
  const { items } = useOutbox();
  const { online } = useSync();
  const [item] = useState(() => items.find(i => i.id === id));
  const q = useQuery<BillDetail>(item ? null : `/bills/${id}`);
  const [start, setStart] = useState<{ place: string; fresh: Form; kept?: Kept; was?: Bill } | null>(null);
  const place = `edit ${id}`;
  // Start from the newest version, never from a saved copy that is still being checked.
  const [asked, setAsked] = useState(false);
  useEffect(() => { void q.reload().then(() => setAsked(true)); }, []);
  const fresh = !item && asked && !q.loading ? q.data : undefined;
  useEffect(() => {
    if (start || !snap) return;
    if (item) return setStart({ place, fresh: fromBill(item.bill) });
    if (fresh?.can.edit) void readTyped(place, snap.me.personId).then(kept => setStart({ place, fresh: fromBill(kept?.was ?? fresh.bill), kept, was: kept?.was ?? fresh.bill }));
  }, [fresh, !snap]);
  const title = item ? 'Fix bill' : 'Edit bill';
  if (start) return <Edit mode={item ? 'fix' : 'edit'} id={id} image={item?.image?.blob} {...start} />;
  const open = <Btn size="md" onClick={() => go(`/bill/${id}`, { replace: true })}>Open the bill</Btn>;
  if (fresh && !fresh.can.edit) return <><Bar closeIcon title={title} /><div className="pad" style={{ margin: 'auto 0' }}><Empty icon="lock" title="You cannot change this bill" text="Only the person who added it or the group owner can. You can dispute it or ask a question instead." action={open} /></div></>;
  if (q.error) return <><Bar closeIcon title={title} /><div className="pad" style={{ margin: 'auto 0' }}>{q.error.code === 'not-found' ? <Empty art="search" title="Bill not found" text="It may have been removed, or you are not on it." /> : <ErrorState title={online ? undefined : 'Editing needs a connection'} text={online ? undefined : 'Connect to the internet and try again.'} error={q.error} busy={q.loading} onRetry={() => void q.reload()} />}</div></>;
  return <Wait title={title} />;
}

const text = (f: Form) => JSON.stringify(f, (_, v) => (v instanceof Blob ? [v.size, v.type] : v));

interface EditProps { mode: 'new' | 'edit' | 'fix'; place: string; fresh: Form; kept?: Kept; was?: Bill; id?: string; image?: Blob }
function Edit({ mode, place, fresh, kept, was, id = '', image }: EditProps) {
  const n = useNames();
  const { me } = n;
  const snap = useSnapshot()!;
  const { online, keeps } = useSync();
  const draft = useDraft();
  const outbox = useOutbox();
  const [f, setF] = useState(kept?.form ?? fresh);
  const [restored, setRestored] = useState(!!kept);
  const [sheet, setSheet] = useState<'' | 'leave' | 'again' | 'review'>('');
  const [reason, setReason] = useState('');
  const [clash, setClash] = useState<{ mine: BillInput; latest: Bill } | null>(null);
  const sums = useMemo(() => work(f, me), [f, me]);
  const group = snap.groups.find(g => g.id === f.groupId);
  const add = useSave(saveBill);
  const edit = useSave(editBill);
  const fix = useSave(async (i: { bill: BillInput }) => { await outbox.fix(id, i.bill); return true; });
  const save = mode === 'new' ? add : mode === 'edit' ? edit : fix;
  // What was typed is written to the phone a moment later, and once more when the screen closes.
  const now = useRef({ f, over: false });
  /** Off to make a group for this bill, so nothing has to be said. */
  const leaving = useRef(false);
  now.current.f = f;
  const dirty = text(f) !== text(fresh);
  // A receipt is worth keeping even before anything is typed.
  const worth = () => mode !== 'fix' && !now.current.over && (place.startsWith('receipt') || text(now.current.f) !== text(fresh));
  useEffect(() => {
    const write = () => { if (mode !== 'fix' && !now.current.over) void (text(now.current.f) !== text(fresh) ? keepTyped(place, { form: now.current.f, me, at: Date.now(), was }) : dropTyped(place)); };
    const t = setTimeout(write, 250);
    document.addEventListener('visibilitychange', write);
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', write); };
  }, [f]);
  useEffect(() => {
    const here = location.hash.slice(1);
    return () => {
      if (!worth()) return;
      if (text(now.current.f) !== text(fresh)) void keepTyped(place, { form: now.current.f, me, at: Date.now(), was });
      if (!leaving.current) toast('Your unfinished bill is kept on this phone', { icon: 'archive', action: 'Open', onAction: () => go(here) });
    };
  }, []);
  const done = () => { now.current.over = true; void dropTyped(place); if (place.startsWith('receipt')) void clearDraft(); };
  const out = () => back(mode === 'new' ? '/' : `/bill/${id}`);
  const discard = () => { done(); out(); };
  const leave = () => (worth() ? setSheet('leave') : discard());
  const newGroup = async () => {
    leaving.current = true;
    await keepTyped(CARRY, { form: f, me, at: Date.now(), from: { place, groups: snap.groups.map(g => g.id) } });
    go('/new-group?then=add');
  };
  const input = () => toInput(f, sums);

  const submit = async (withoutImage = false) => {
    if (sums.missing || now.current.over) return haptic.error();
    if (mode === 'edit') { edit.clear(); return setSheet('review'); }
    if (mode === 'fix') {
      if (!(await fix.run({ bill: input() }))) return haptic.error();
      done(); haptic.success(); toast('Bill fixed', { icon: 'check-circle' });
      return back(`/bill/${id}`);
    }
    const made = await add.run({ bill: input(), image: withoutImage ? undefined : f.image });
    if (!made) return haptic.error();
    if (now.current.over) return;
    done();
    haptic.success();
    toast(made.queued ? 'Saved on this phone. It will be sent when you are online' : 'Bill added', { icon: made.queued ? 'clock' : 'check-circle' });
    go(`/bill/${made.id}`, { replace: true });
  };
  const change = async (mine: BillInput, version: number, latest?: Bill) => {
    // The image in the newest version stays, unless you changed yours.
    const bill = latest && mine.receiptId === was!.receiptId ? { ...mine, receiptId: latest.receiptId } : mine;
    const ok = await edit.run({ id, version, reason: reason.trim(), bill, image: f.image });
    if (now.current.over) return;
    if (!ok) return haptic.error();
    done();
    haptic.success();
    toast('Bill changed. Everyone affected was told', { icon: 'check-circle' });
    back(`/bill/${id}`);
  };
  const refused = edit.error?.code === 'conflict' ? (edit.error.latest as Bill | undefined) : undefined;
  useEffect(() => { if (refused && mode === 'edit') { setSheet(''); setClash({ mine: input(), latest: refused }); } }, [edit.error]);

  const up = (p: Partial<Form>) => { setF(x => ({ ...x, ...p })); save.clear(); };
  const same = mode === 'edit' && !differs(was!, input(), f.image);
  const missing = sums.missing ?? (same ? 'Nothing has changed yet' : undefined);
  const title = mode === 'new' ? 'Add bill' : mode === 'edit' ? 'Edit bill' : 'Fix bill';
  const saved = (add.error?.code === 'conflict' && (add.error.latest as BillDetail | undefined)?.bill) || undefined;
  return (
    <>
      <Bar closeIcon title={title} onBack={leave} />
      <div className="pad stack s6" style={{ paddingBlock: '8px 24px' }}>
        {restored && <Banner tone="info" icon="archive" title="Your unfinished bill" action={<Btn kind="" size="sm" onClick={() => setSheet('again')}>Start again</Btn>}>Nothing you typed was lost.</Banner>}
        {mode === 'new' && !place.startsWith('receipt') && draft?.use === 'bill' && !dirty && <Banner tone="info" icon="receipt" title="A receipt is waiting" action={<Btn kind="" size="sm" onClick={() => go('/add?receipt=1', { replace: true })}>Use it</Btn>}>{[draft.facts.amount && rupees(draft.facts.amount), draft.facts.payee?.name].filter(Boolean).join(' at ') || 'You read one but did not finish.'}</Banner>}
        {mode === 'new' && !online && <Banner tone="pend" icon="wifi-off" title="You are offline">{keeps ? 'You can still save. The bill waits on this phone and is sent later.' : 'You can still save, but keep this tab open until you are online again.'}</Banner>}
        {mode === 'edit' && !online && <Banner tone="pend" icon="wifi-off" title="Editing needs a connection">What you type is kept until you are back online.</Banner>}
        <What f={f} up={up} />
        <Where f={f} setF={setF} locked={mode !== 'new'} onNewGroup={() => void newGroup()} />
        <Who f={f} setF={x => { setF(x); save.clear(); }} group={group} />
        <Paid f={f} setF={x => { setF(x); save.clear(); }} sums={sums} group={group} />
        <Split f={f} setF={x => { setF(x); save.clear(); }} sums={sums} was={was} />
        <Extras f={f} up={up} old={image} />
      </div>
      <div className="foot stick">
        <Problem error={mode === 'edit' || !save.error ? undefined : save.error} />
        {add.error?.field === 'receipt' && f.image && <Btn kind="b3" wide onClick={() => void submit(true)}>Save without the image</Btn>}
        {saved && <Btn kind="b3" wide onClick={() => { done(); go(`/bill/${saved.id}`, { replace: true }); }}>Open the bill</Btn>}
        <p className="mu ctr num" role="status">{missing ?? `${rupees(f.total)} shared by ${count(f.people.length, 'person', 'people')}`}</p>
        <Btn wide busy={save.busy && mode !== 'edit'} disabled={!!missing || (mode === 'edit' && !online)} onClick={() => void submit()}>{mode === 'edit' ? 'Check the change' : save.error ? 'Try again' : online || mode === 'fix' ? 'Save bill' : 'Save on this phone'}</Btn>
      </div>
      <Sheet open={sheet === 'leave'} title="Leave this bill?" onClose={() => setSheet('')}>
        <ActionRow icon="archive" label="Keep it for later" note="It stays on this phone only" onClick={out} />
        <ActionRow icon="trash" label="Throw it away" danger onClick={discard} />
      </Sheet>
      <Sheet open={sheet === 'again'} title="Start again?" onClose={() => setSheet('')}>
        <ActionRow icon="trash" label="Throw away what I typed" danger onClick={() => { setF(fresh); setRestored(false); setSheet(''); }} />
        <ActionRow icon="edit" label="Keep it" onClick={() => setSheet('')} />
      </Sheet>
      {was && <Sheet open={sheet === 'review'} title="Check the change" onClose={() => { if (!edit.busy) setSheet(''); }}>
        <Review was={was} next={input()} image={!!f.image} reason={reason} setReason={r => { setReason(r); edit.clear(); }} busy={edit.busy} error={edit.error} onSave={() => void change(input(), was.version)} />
      </Sheet>}
      {clash && <Clash {...clash} id={id} busy={edit.busy} error={edit.error?.code === 'conflict' ? undefined : edit.error} onKeep={() => void change(clash.mine, clash.latest.version, clash.latest)} onLatest={discard} onClose={() => { setClash(null); edit.clear(); }} />}
    </>
  );
}

/* ---------- amount, reason, category, date ---------- */

type Up = (p: Partial<Form>) => void;
function What({ f, up }: { f: Form; up: Up }) {
  const [open, setOpen] = useState<'' | 'date' | 'category'>('');
  const c = category(f.category);
  const d3 = d3For(c.icon);
  return (
    <div className="stack s4">
      <Field label="Amount"><MoneyInput big label="Amount in rupees" value={f.total} onChange={total => up({ total })} /></Field>
      <TextField label="What was it for?" value={f.title} maxLength={80} autoComplete="off" placeholder="Dinner, cab, rent" onChange={title => up({ title, ...(f.picked ? {} : { category: guessCategory(title) }) })} />
      <div className="two">
        <div style={{ minWidth: 0 }}><span className="lb" aria-hidden="true">Category</span><button type="button" className="fld" style={{ paddingInline: 12 }} aria-label={`Category: ${c.name}. Change`} onClick={() => setOpen('category')}>{d3 ? <D3 n={d3} s={32} /> : <Icon n={c.icon} />}<span className="cut grow">{c.name}</span></button></div>
        <div style={{ minWidth: 0 }}><span className="lb" aria-hidden="true">Date</span><button type="button" className="fld" style={{ paddingInline: 12 }} aria-label={`Date: ${fullDate(f.date)}. Change`} onClick={() => setOpen('date')}><Icon n="calendar" /><span className="cut grow">{niceDate(f.date)}</span></button></div>
      </div>
      <DateSheet open={open === 'date'} value={f.date} onPick={date => up({ date })} onClose={() => setOpen('')} />
      <Sheet open={open === 'category'} title="What kind of bill?" onClose={() => setOpen('')}>
        <Tiles label="Category" value={f.category} items={categories().map(x => ({ id: x.id, label: x.name, icon: x.icon, d3: d3For(x.icon) }))} onPick={id => { up({ category: id, picked: true }); setOpen(''); }} />
      </Sheet>
    </div>
  );
}

/* ---------- direct or in a group ---------- */

type SetF = (change: (f: Form) => Form) => void;
function Where({ f, setF, locked, onNewGroup }: { f: Form; setF: SetF; locked: boolean; onNewGroup: () => void }) {
  const n = useNames();
  const snap = useSnapshot()!;
  const groups = snap.groups.filter(g => !g.archived && !g.deleted);
  const now = snap.groups.find(g => g.id === f.groupId);
  if (locked) return <p className="row s2 mu"><Icon n={now ? groupType(now.type).icon : 'users'} s={20} /><span className="grow">{f.groupId ? `In ${n.group(f.groupId)}` : 'Direct, not in a group'}. A saved bill stays in its place.</span></p>;
  return (
    <div className="stack s2">
      <Segmented id="place" label="Where does it belong?" value={f.place} options={[['direct', 'Direct'], ['group', 'In a group']]} onChange={v => setF(x => {
        if (v === x.place) return x;
        if (v === 'direct') return moveTo(x, null, n.me);
        return groups.length === 1 ? moveTo(x, groups[0], n.me) : { ...x, place: 'group', groupId: null };
      })} />
      {f.place === 'group' && (groups.length ? (
        <div className="scroll-x" role="group" aria-label="Group">{groups.map(g => (
          <button key={g.id} type="button" className={`fc ${g.id === f.groupId ? 'on' : ''}`} aria-pressed={g.id === f.groupId} onClick={() => { haptic.pick(); if (g.id !== f.groupId) setF(x => moveTo(x, g, n.me)); }}><Icon n={groupType(g.type).icon} /><span className="cut" style={{ maxWidth: 200 }}>{g.name}</span></button>
        ))}<button type="button" className="fc" onClick={onNewGroup}><Icon n="plus" />New group</button></div>
      ) : <Empty icon="users" title="No groups yet" text="Make one for a trip or your home. This bill is kept while you do." action={<Btn kind="b3" size="md" icon="plus" onClick={onNewGroup}>New group</Btn>} />)}
    </div>
  );
}

/* ---------- who shares it ---------- */

const FEW = 8;
function Who({ f, setF, group }: { f: Form; setF: SetF; group?: Group }) {
  const n = useNames();
  const [open, setOpen] = useState(false);
  const inGroup = f.place === 'group';
  const others = f.people.filter(p => p !== n.me);
  const pool = usePool(group, !inGroup, others);
  const flip = (id: string) => { haptic.pick(); setF(x => setPeople(x, x.people.includes(id) ? x.people.filter(p => p !== id) : [...x.people, id])); };
  if (inGroup && !group) return null;
  // Chosen people first, then a few others who are likely.
  const likely = inGroup ? pool : [...others, ...pool.filter(p => !others.includes(p)).slice(0, others.length ? 3 : 5)];
  const chips = likely.slice(0, FEW);
  return (
    <section className="box" aria-labelledby="who">
      <h2 className="t4" id="who">Who shares it?</h2>
      <label className="row between" style={{ minHeight: 48, cursor: 'pointer' }}><span className="grow"><b className="bl">Include me</b><span className="mu" style={{ display: 'block' }}>{f.people.includes(n.me) ? 'You pay a share' : 'You do not pay a share'}</span></span>
        <input className="tg" type="checkbox" role="switch" aria-label="Include me" checked={f.people.includes(n.me)} onChange={e => { haptic.tap(); const on = e.target.checked; setF(x => setPeople(x, on ? [n.me, ...x.people.filter(p => p !== n.me)] : x.people.filter(p => p !== n.me))); }} /></label>
      <div className="fcs" role="group" aria-label="Who shares it">
        {chips.map(id => { const on = f.people.includes(id); return <button key={id} type="button" className={`fc ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => flip(id)}><Face id={id} size="s" /><span className="cut" style={{ maxWidth: 160 }}>{n.first(id)}</span>{on && <Icon n="check" />}</button>; })}
        <button type="button" className="fc" onClick={() => setOpen(true)}><Icon n={inGroup ? 'users' : 'user-plus'} />{inGroup ? (pool.length > chips.length ? `All ${pool.length} people` : 'Add or find') : 'Someone else'}</button>
      </div>
      <p className="mu">{count(f.people.length, 'person shares', 'people share')} this bill</p>
      <PeopleSheet open={open} title="Who shares it?" pool={pool} value={others} group={inGroup ? group : undefined} onClose={() => setOpen(false)} onChange={ids => setF(x => setPeople(x, [...(x.people.includes(n.me) ? [n.me] : []), ...ids]))} />
    </section>
  );
}

/* ---------- who paid ---------- */

function Paid({ f, setF, sums, group }: { f: Form; setF: SetF; sums: Sums; group?: Group }) {
  const n = useNames();
  const [several, setSeveral] = useState(f.payers.length > 1);
  const [open, setOpen] = useState(false);
  const inGroup = f.place === 'group';
  const pool = [n.me, ...usePool(group, !inGroup, [...f.people, ...f.payers])];
  if (inGroup && !group) return null;
  const chips = [...new Set([n.me, ...f.payers, ...f.people])].slice(0, FEW);
  const choose = (id: string) => {
    haptic.pick();
    setF(x => (!several ? setPayers(x, [id]) : x.payers.includes(id) ? (x.payers.length > 1 ? setPayers(x, x.payers.filter(p => p !== id)) : x) : setPayers(x, [...x.payers, id])));
  };
  return (
    <section className="box" aria-labelledby="paid">
      <h2 className="t4" id="paid">Who paid?</h2>
      <div className="fcs" role="group" aria-label="Who paid">
        {chips.map(id => { const on = f.payers.includes(id); return <button key={id} type="button" className={`fc ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => choose(id)}><Face id={id} size="s" /><span className="cut" style={{ maxWidth: 160 }}>{n.first(id)}</span>{on && <Icon n="check" />}</button>; })}
        <button type="button" className="fc" onClick={() => setOpen(true)}><Icon n="users" />Someone else</button>
      </div>
      {f.payers.length > 1 && (
        <div className="stack s2">
          {sums.payers.map(p => <div key={p.id} className="row between"><span className="row s2 grow"><Face id={p.id} size="s" /><b className="bl cut">{n.name(p.id)}</b></span><MoneyInput label={`${n.name(p.id)} paid`} value={p.amount} pinned={f.paidFixed.includes(p.id)} describedBy="paid-note" wrong={sums.payLeft !== 0} onChange={v => setF(x => typePaid(x, sums.payers, p.id, v))} /></div>)}
          <div className="row between" style={{ minHeight: 48 }}>
            <span id="paid-note" className={`mu num row s2 ${sums.payLeft === 0 ? 'tx-o' : 'tx-w'}`} role="status"><Icon n={sums.payLeft === 0 ? 'check-circle' : 'alert-circle'} s={18} />{sums.payLeft === 0 ? `Adds up to ${rupees(f.total)}` : sums.payLeft > 0 ? `${rupees(sums.payLeft)} still to assign` : `${rupees(sums.payLeft)} too much`}</span>
            {f.paidFixed.length > 0 && <button type="button" className="lk" onClick={() => setF(x => setPayers(x, x.payers))}>Make equal</button>}
          </div>
        </div>
      )}
      <button type="button" className="lk" style={{ justifySelf: 'start' }} aria-pressed={several} onClick={() => { haptic.pick(); if (several) setF(x => setPayers(x, x.payers.slice(0, 1))); setSeveral(!several); }}>{several ? 'Only one person paid' : 'Several people paid'}</button>
      {several && f.payers.length < 2 && <span className="hp"><Icon n="info" />Choose everyone who paid</span>}
      <PeopleSheet open={open} one={!several} title="Who paid?" note="They can pay without sharing the cost." pool={pool} value={f.payers} group={inGroup ? group : undefined} onClose={() => setOpen(false)} onChange={ids => { if (ids.length) setF(x => setPayers(x, ids)); }} />
    </section>
  );
}

/* ---------- each person: paid, share, result ---------- */

function Split({ f, setF, sums, was }: { f: Form; setF: SetF; sums: Sums; was?: Bill }) {
  const n = useNames();
  if (!f.people.length || (f.place === 'group' && !f.groupId)) return null;
  const everyone = [...new Set([...f.people, ...f.payers])];
  const nets = billNets({ payers: sums.payers, shares: sums.shares });
  const ready = f.total > 0 && sums.payLeft === 0 && sums.shareLeft === 0;
  const paid = (id: string) => sums.payers.find(p => p.id === id)?.amount ?? 0;
  const moved = was && f.method === 'exact' && was.total !== f.total;
  return (
    <section className="stack" aria-labelledby="split">
      <h2 className="t4" id="split">How is it split?</h2>
      <Segmented id="method" label="How is it split?" value={f.method} options={[['equal', 'Equally'], ['exact', 'Exact amounts']]} onChange={method => setF(x => ({ ...x, method, exact: {}, fixed: [] }))} />
      <p className="mu">{!f.total ? 'Enter the amount to see each share.' : moved ? 'The saved shares moved by an equal part each. Choose Equally to start again.' : f.method === 'equal' ? 'Everyone pays the same. Type an amount to change one share.' : 'Type a share. The difference is spread over the others.'}</p>
      <div className="lst">
        {everyone.map(id => {
          const shares = f.people.includes(id);
          const before = was?.shares[id];
          return (
            <div key={id} className="li" style={{ flexWrap: 'wrap', rowGap: 6 }}>
              <Face id={id} />
              <span className="tx"><b style={{ overflowWrap: 'anywhere' }}>{n.name(id)}</b>{before !== undefined && before !== sums.shares[id] && shares && <small className="num">Was {rupees(before)}</small>}{sums.rounded.includes(id) && <small>1 paisa more</small>}{!shares && <small>Does not share the cost</small>}</span>
              {shares && <MoneyInput label={`Share for ${n.name(id)}`} value={sums.shares[id] ?? 0} disabled={!f.total} pinned={f.method === 'exact' && f.fixed.includes(id)} describedBy={f.total ? 'shares-note' : undefined} wrong={sums.shareLeft < 0} onChange={v => setF(x => typeShare(x, sums.shares, id, v))} />}
              {ready && <span className="mu row between wrap" style={{ width: '100%', paddingLeft: 52, rowGap: 2 }}><span className="num">{paid(id) ? `Paid ${rupees(paid(id))}` : 'Did not pay'}</span><Result v={nets[id] ?? 0} you={id === n.me} /></span>}
            </div>
          );
        })}
      </div>
      {f.total > 0 && <p id="shares-note" className={`mu num row s2 ${sums.shareLeft === 0 ? 'tx-o' : 'tx-w'}`} role="status"><Icon n={sums.shareLeft === 0 ? 'check-circle' : 'alert-circle'} s={18} />{sums.shareLeft === 0 ? `Shares add up to ${rupees(f.total)}${sums.rounded.length ? '. The leftover paise are shown above' : ''}` : sums.shareLeft > 0 ? `${rupees(sums.shareLeft)} still to share out` : `${rupees(sums.shareLeft)} too much`}</p>}
    </section>
  );
}

/* ---------- receipt and note ---------- */

function Extras({ f, up, old }: { f: Form; up: Up; old?: Blob }) {
  const picked = useBlobUrl(f.image ?? old);
  const kept = useReceipt(f.image ? undefined : f.receiptId);
  const has = !!f.image || !!old || !!f.receiptId;
  return (
    <section className="stack s4" aria-label="Receipt and note">
      {has ? <ReceiptRow url={picked ?? kept.url} missing={kept.error ? 'It could not be loaded now' : undefined} onRemove={old ? undefined : () => up({ image: undefined, receiptId: undefined })} /> : <AddReceipt onImage={image => up({ image, receiptId: undefined })} />}
      <TextArea label="Note (optional)" value={f.note} placeholder="Anything your friends should know" onChange={note => up({ note })} />
    </section>
  );
}

/* ---------- before a change is saved ---------- */

function Review({ was, next, image, reason, setReason, busy, error, onSave }: { was: Bill; next: BillInput; image: boolean; reason: string; setReason: (r: string) => void; busy: boolean; error?: { message: string }; onSave: () => void }) {
  const n = useNames();
  const [tried, setTried] = useState(false);
  const { payers, shares, ...plain } = { ...next };
  const rest = changesOf(was, { ...plain, shares: was.shares, payers: was.payers }, n).concat(image ? ['Receipt image added'] : []);
  const paid = (b: BillInput, id: string) => b.payers.find(p => p.id === id)?.amount ?? 0;
  const everyone = [...new Set([...was.participants, ...next.participants, ...was.payers.map(p => p.id), ...payers.map(p => p.id)])];
  const moved = everyone.filter(id => was.shares[id] !== shares[id] || paid(was, id) !== paid(next, id));
  return (
    <form className="stack s4" onSubmit={e => { e.preventDefault(); setTried(true); if (reason.trim()) onSave(); else haptic.error(); }}>
      {rest.length > 0 && <ul className="stack s2 bm">{rest.map(r => <li key={r} className="num" style={{ overflowWrap: 'anywhere' }}>{r}</li>)}</ul>}
      {moved.length > 0 && (
        <table className="vs">
          <thead><tr><th scope="col">Share before</th><th scope="col">Share after</th></tr></thead>
          <tbody>{moved.map(id => (
            <Fragment key={id}><tr><th scope="rowgroup" colSpan={2}>{n.name(id)}</th></tr><tr>
              {[was, next].map((b, i) => <td key={i} className="num">{b.participants.includes(id) ? rupees(b.shares[id] ?? 0) : 'Not sharing'}{paid(was, id) !== paid(next, id) && <span className="mu" style={{ display: 'block' }}>Paid {rupees(paid(b, id))}</span>}</td>)}</tr></Fragment>
          ))}</tbody>
        </table>
      )}
      {next.total === was.total && moved.length > 0 && <p className="mu num">The total stays {rupees(next.total)}.</p>}
      <TextField label="Reason for the change" value={reason} maxLength={300} autoComplete="off" placeholder="Left early, wrong amount" onChange={setReason} error={tried && !reason.trim() ? 'Say why you are changing this' : undefined} help="Everyone on the bill can read it." />
      <Problem error={error} />
      <Btn wide type="submit" busy={busy}>{error ? 'Try again' : 'Save changes'}</Btn>
    </form>
  );
}

function Clash({ mine, latest, id, busy, error, onKeep, onLatest, onClose }: { mine: BillInput; latest: Bill; id: string; busy: boolean; error?: { message: string }; onKeep: () => void; onLatest: () => void; onClose: () => void }) {
  const n = useNames();
  const { data } = useQuery<BillDetail>(`/bills/${id}`);
  const by = data?.history.findLast(h => ['edited', 'deleted', 'restored'].includes(h.what))?.by;
  useEffect(() => { if (error) { haptic.error(); toast(error.message, { icon: 'alert-circle' }); } }, [error]);
  return <ConflictSheet<BillInput> open mine={mine} latest={latest} by={by && (by === n.me ? 'You, on another device,' : n.name(by))} fields={billFields([mine, latest], n.name, n.group)} busy={busy} onKeepMine={onKeep} onUseLatest={onLatest} onClose={onClose} />;
}

