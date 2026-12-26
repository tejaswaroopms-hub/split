import { useMemo, useState } from 'react';
import type { Bill, Payment, Person as PersonT, Snapshot } from '../../shared/api';
import { niceDate, rupees } from '../../shared/money/format';
import { balancesWith, pairByScope } from '../../shared/money/ledger';
import { DIRECT } from '../../shared/money/types';
import { block, renamePerson, report } from '../data/actions';
import { useBillsWithWaiting, usePages, useSave, useSnapshot } from '../data/hooks';
import { go, type ScreenProps } from '../nav';
import { groupType } from '../ui/categories';
import { ActionRow, Avatar, Balance, Banner, Bar, Btn, Dialog, Empty, haptic, Head, Icon, IconBtn, panelOf, Problem, Rise, Sheet, Skeleton, Tabs, TextArea, TextField, toast } from '../ui/kit';
import { Big, BillRow, bookOf, InviteSheet, keepTab, Missing, MonthList, PaymentRow, useStep } from './parts/groups-bits';

export default function Person({ id, query }: ScreenProps) {
  const s = useSnapshot();
  const p = s?.people.find(x => x.id === id);
  if (!s) return <><Bar title="Person" /><div className="pad"><Skeleton kind="page" /></div></>;
  if (!p) return <><Bar title="Person" /><Missing title="Person not found" text="They may have joined with their own account, or the link is old." /></>;
  return <PersonOf s={s} p={p} start={query.get('tab')} />;
}

type Tab = 'bills' | 'payments';
function PersonOf({ s, p, start }: { s: Snapshot; p: PersonT; start: string | null }) {
  const me = s.me.personId;
  const [tab, setTab] = useState<Tab>(start === 'payments' ? 'payments' : 'bills');
  const [open, setOpen] = useState<Open>('');
  const { v, scopes } = useMemo(() => {
    const book = bookOf(s);
    return {
      v: balancesWith(book, s.me.personId)[p.id] ?? 0,
      scopes: Object.entries(pairByScope(book, s.me.personId, p.id)).sort(([a], [b]) => Number(b === DIRECT) - Number(a === DIRECT)),
    };
  }, [s, p.id]);
  const pending = s.pending.filter(x => x.from === p.id || x.to === p.id);
  const disputed = s.disputed.filter(d => d.personId === p.id);
  const group = (id: string) => s.groups.find(g => g.id === id);
  const place = (id: string | null) => (id && id !== DIRECT ? group(id)?.name ?? 'A group you left' : 'Direct');
  const active = p.kind !== 'deleted' && !p.blocked;
  return (
    <>
      <Bar title={p.name} right={p.kind === 'deleted' ? undefined : <IconBtn n="more" label="More" onClick={() => setOpen('menu')} />} />
      <div className="pad stack s6" style={{ paddingBottom: 32 }}>
        {p.blocked && <Banner tone="info" icon="block" title="You blocked this person" action={<Btn kind="" size="sm" onClick={() => setOpen('unblock')}>Unblock</Btn>}>Old balances stay.</Banner>}
        {p.kind === 'deleted' && <Banner tone="info" icon="user" title="This account was deleted">Your bills together stay, so the totals are still right.</Banner>}
        <Rise className="hero orb">
          <div className="row"><Avatar who={p} size="l" /><div className="grow"><div className="l">{v > 0 ? 'Owes you' : v < 0 ? 'You owe' : scopes.length ? 'What you owe each other is the same' : 'You are settled up'}</div><Big v={v} /></div></div>
          <div className="pair" style={active ? undefined : { gridTemplateColumns: '1fr' }}>
            <Btn kind="bw" size="md" icon="handshake" wide onClick={() => go('/settle?person=' + p.id)}>Settle up</Btn>
            {active && <Btn kind="bg" size="md" icon="plus" wide onClick={() => go('/add?person=' + p.id)}>Add bill</Btn>}
          </div>
        </Rise>

        {p.mine && p.kind === 'guest' && <Banner tone="paid" icon="user-plus" title="Not on Split yet" action={<Btn kind="" size="sm" onClick={() => setOpen('invite')}>Invite</Btn>}>Invite {p.name} to see these bills.</Banner>}

        {scopes.length > 0 && (
          <section className="stack s2">
            <Head>Where it comes from</Head>
            <div className="lst">{scopes.map(([k, x]) => {
              const g = group(k);
              const inside = <><span className="lead"><Icon n={g ? groupType(g.type).icon : k === DIRECT ? 'user' : 'users'} /></span><span className="tx"><b className="cut">{place(k)}</b><small>{k === DIRECT ? 'Bills outside groups' : 'Group'}</small></span><Balance v={x} /></>;
              return g ? <button key={k} type="button" className="li" onClick={() => go('/group/' + k)}>{inside}</button> : <div key={k} className="li">{inside}</div>;
            })}</div>
          </section>
        )}

        {pending.length + disputed.length > 0 && (
          <section className="stack s2">
            <Head>Not in the balance yet</Head>
            <div className="lst">
              {pending.map(x => <button key={x.id} type="button" className="li" onClick={() => go('/payment/' + x.id)}><span className="lead" style={{ background: 'var(--pend-bg)', color: 'var(--pend-ink)' }}><Icon n="clock" /></span><span className="tx"><b>Pending payment</b><small>{x.to === me ? 'To you. Confirm it when the money came' : 'From you. Waiting for them to confirm'} · {niceDate(x.date)}</small></span><b className="num">{rupees(x.amount)}</b></button>)}
              {disputed.map(d => <button key={d.billId + d.scope} type="button" className="li" onClick={() => go('/bill/' + d.billId)}><span className="lead" style={{ background: 'var(--disp-bg)', color: 'var(--disp)' }}><Icon n="alert-circle" /></span><span className="tx"><b className="cut">{d.title}</b><small>Disputed. {d.direction === 'owed' ? 'They would owe you this' : 'You would owe this'} · {place(d.scope)}</small></span><b className="num">{rupees(d.amount)}</b></button>)}
            </div>
          </section>
        )}

        <div className="stack s4">
          <Tabs id="person" label="Together" value={tab} onChange={t => { setTab(t); keepTab(`/person/${p.id}${t === 'bills' ? '' : '?tab=payments'}`); }} options={[['bills', 'Bills together'], ['payments', 'Payments']]} />
          <div {...panelOf('person', tab)}><Rise key={tab}>{tab === 'bills' ? <Bills p={p} place={place} canAdd={active} /> : <Payments p={p} />}</Rise></div>
        </div>
      </div>
      <Menu p={p} open={open} setOpen={setOpen} />
      <InviteSheet open={open === 'invite'} person={p} onClose={() => setOpen('')} />
    </>
  );
}

function Bills({ p, place, canAdd }: { p: PersonT; place: (id: string | null) => string; canAdd: boolean }) {
  const q = usePages<Bill>('/bills?person=' + p.id);
  const items = useBillsWithWaiting(q.items, { personId: p.id });
  return <MonthList q={q} items={items} older="Show older bills" row={b => <BillRow b={b} place={place(b.groupId)} />}
    empty={<Empty art="bill" title="No bills together yet" text={canAdd ? 'Add one just for you two, or in a group.' : 'You have not shared a bill.'} action={canAdd && <Btn kind="b3" size="md" icon="plus" onClick={() => go('/add?person=' + p.id)}>Add the first bill</Btn>} />} />;
}
function Payments({ p }: { p: PersonT }) {
  const q = usePages<Payment>('/payments?person=' + p.id);
  return <MonthList q={q} older="Show older payments" row={x => <PaymentRow p={x} />} empty={<Empty icon="wallet" title="No payments yet" text="Pay in your UPI app or in cash, then record it here with Settle up." action={<Btn kind="b3" size="md" icon="wallet" onClick={() => go('/settle?person=' + p.id)}>Settle up</Btn>} />} />;
}

/* ---------- menu ---------- */

type Open = '' | 'menu' | 'rename' | 'block' | 'unblock' | 'report' | 'invite';
function Menu({ p, open, setOpen }: { p: PersonT; open: Open; setOpen: (o: Open) => void }) {
  const change = useStep(block);
  const close = () => setOpen('');
  const turn = async (on: boolean) => { await change({ personId: p.id, on }); haptic.success(); toast(on ? 'Blocked. Old balances stay' : 'Unblocked', { icon: 'check-circle' }); };
  const own = p.mine && p.kind === 'guest';
  return (
    <>
      <Sheet open={open === 'menu'} title={p.name} onClose={close}>
        {own && <ActionRow icon="edit" label="Rename" note="Everyone who shares a bill with them sees the new name" onClick={() => setOpen('rename')} />}
        {own && <ActionRow icon="share" label="Invite to Split" note="Send a link, so they see their bills" onClick={() => setOpen('invite')} />}
        {p.kind === 'user' && <>
          <ActionRow icon="block" label={p.blocked ? 'Unblock' : 'Block'} note={p.blocked ? 'They can add you to bills and groups again' : 'They cannot add you to new bills or groups. Old balances stay'} onClick={() => setOpen(p.blocked ? 'unblock' : 'block')} />
          <ActionRow icon="flag" label="Report" note="Tell the person who runs Split" onClick={() => setOpen('report')} />
        </>}
        {p.kind === 'guest' && !p.mine && <p className="lede">Someone else added {p.name} by name, so only they can rename or invite them.</p>}
      </Sheet>
      <Dialog open={open === 'block'} danger title={`Block ${p.name}?`} text="They cannot add you to new bills or groups. Old balances stay, and you can still settle them. They are not told." yes="Block" onClose={close} onYes={() => turn(true)} />
      <Dialog open={open === 'unblock'} title={`Unblock ${p.name}?`} text="They can add you to bills and groups again." yes="Unblock" onClose={close} onYes={() => turn(false)} />
      <Sheet open={open === 'rename'} title="Rename" onClose={close}><Rename p={p} onDone={close} /></Sheet>
      <Sheet open={open === 'report'} title={`Report ${p.name}`} onClose={close}><Report p={p} onDone={close} /></Sheet>
    </>
  );
}

function Rename({ p, onDone }: { p: PersonT; onDone: () => void }) {
  const [name, setName] = useState(p.name);
  const save = useSave(renamePerson);
  const send = async () => {
    if (!name.trim()) return haptic.error();
    if (!(await save.run({ id: p.id, name: name.trim() }))) return haptic.error();
    haptic.success();
    toast('Name saved', { icon: 'check-circle' });
    onDone();
  };
  return (
    <form className="stack s4" noValidate onSubmit={e => { e.preventDefault(); void send(); }}>
      <TextField label="Name" value={name} onChange={setName} maxLength={40} autoComplete="off" autoFocus error={name.trim() ? undefined : 'Enter a name'} />
      <Problem error={save.error} />
      <Btn type="submit" wide busy={save.busy} disabled={!name.trim()}>Save name</Btn>
    </form>
  );
}
function Report({ p, onDone }: { p: PersonT; onDone: () => void }) {
  const [why, setWhy] = useState('');
  const save = useSave(report);
  const send = async () => {
    if (!why.trim()) return;
    if (!(await save.run({ personId: p.id, reason: why.trim() }))) return haptic.error();
    haptic.success();
    toast('Report sent', { icon: 'check-circle' });
    onDone();
  };
  return (
    <form className="stack s4" noValidate onSubmit={e => { e.preventDefault(); void send(); }}>
      <p className="lede">This goes to the person who runs Split. {p.name} is not told. To stop them adding you to bills, block them too.</p>
      <TextArea label="What happened?" value={why} onChange={setWhy} maxLength={500} />
      <Problem error={save.error} />
      <Btn type="submit" wide busy={save.busy} disabled={!why.trim()}>Send report</Btn>
    </form>
  );
}
