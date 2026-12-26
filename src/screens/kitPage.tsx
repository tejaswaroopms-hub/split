import { useState } from 'react';
import type { BillInput } from '../../shared/api';
import { billFields } from '../ui/billFields';
import { categories, GROUP_TYPES } from '../ui/categories';
import { ActionRow, Amount, Avatar, Avatars, Balance, Banner, Bar, BillChip, Btn, CheckRow, Chip, ConflictSheet, D3Banner, d3For, DateSheet, Dialog, Done, Empty, ErrorState, FilterChip, Head, IconBtn, Keypad, MoneyInput, OfflineBar, panelOf, Problem, Radios, ReceiptRow, Search, Segmented, Sheet, Skeleton, StatusChip, Stepper, SwipeConfirm, SwipeRow, Switch, Tabs, TextArea, TextField, Tiles, toast } from '../ui/kit';

const P = [{ name: 'Asha Shah', color: 0 }, { name: 'Rohan Mehta', color: 1 }, { name: 'Karan Patel', color: 2 }, { name: 'Meera Iyer', color: 3 }, { name: 'Deleted user', color: 0, kind: 'deleted' as const }];
const bill: BillInput = { title: 'Dinner at Toit', total: 200000, date: '2026-12-20', category: 'food', groupId: null, payers: [{ id: 'a', amount: 200000 }], participants: ['a', 'b'], method: 'equal', input: {}, shares: { a: 100000, b: 100000 } };
const other: BillInput = { ...bill, total: 240000, payers: [{ id: 'a', amount: 240000 }], shares: { a: 120000, b: 120000 }, note: 'Added dessert' };
const names: Record<string, string> = { a: 'Asha', b: 'Rohan' };
const wait = () => new Promise(r => setTimeout(r, 700));

/** Every component, for looking at while building. Not in the published app. */
export default function KitPage() {
  const [open, setOpen] = useState('');
  const [seg, setSeg] = useState<'auto' | 'light' | 'dark'>('auto');
  const [tab, setTab] = useState<'groups' | 'people'>('groups');
  const [rad, setRad] = useState('upi');
  const [on, setOn] = useState(true);
  const [n, setN] = useState(2);
  const [money, setMoney] = useState(123450);
  const [text, setText] = useState('');
  const [day, setDay] = useState('2026-12-20');
  const [cat, setCat] = useState('food');
  const [swipes, setSwipes] = useState(0);
  const [asks, setAsks] = useState(0);
  const close = () => setOpen('');
  return (
    <>
      <OfflineBar online={false} stale />
      <Bar title="Kit" right={<IconBtn n="bell" label="Alerts" badge={3} />} />
      <Tabs id="kit" label="Splits" value={tab} onChange={setTab} options={[['groups', 'Groups'], ['people', 'People']]} />
      <p className="mu" {...panelOf('kit', tab)}>The content of the tab</p>
      <div className="pad stack s6" style={{ paddingBlock: 20 }}>
        <div className="hero"><span className="l">You are owed</span><Amount className="big" v={1248000} /><div className="pair"><Btn kind="bw" size="md">Settle up</Btn><Btn kind="bg" size="md">Remind</Btn></div><span><span className="gc">Goa Trip</span></span></div>
        <Head action="See all" onAction={() => {}}>Buttons</Head>
        <div className="stack">
          <Btn icon="plus" wide>Add bill</Btn><Btn kind="b2" wide>Record a payment</Btn><Btn kind="b3" wide busy>Saving</Btn><div className="pair"><Btn kind="b3">Dispute</Btn><Btn>Accept</Btn></div>
          <div className="row s2 wrap"><Btn size="sm">Small</Btn><Btn size="sm" kind="b3">Tonal</Btn><Btn size="sm" kind="b2">Outline</Btn><Btn size="sm" kind="b4" icon="trash">Delete</Btn><Btn size="sm" disabled>Off</Btn></div>
          <div className="row s2"><IconBtn n="plus" label="Add" kind="f" /><IconBtn n="edit" label="Edit" kind="t" /><IconBtn n="search" label="Search" /><IconBtn n="more" label="More" kind="g" /></div>
        </div>
        <Head>Status</Head>
        <div className="row s2 wrap">{(['waiting', 'accepted', 'review', 'dispute', 'question'] as const).map(r => <StatusChip key={r} reply={r} />)}{(['pending', 'confirmed', 'rejected', 'cancelled'] as const).map(p => <StatusChip key={p} payment={p} />)}{(['active', 'partly', 'settled', 'question', 'deleted'] as const).map(b => <BillChip key={b} state={b} />)}<Chip tone="owed" icon="arrow-up-right">You are owed</Chip><Chip tone="owe" icon="arrow-down-left">You owe</Chip></div>
        <Head>Lists</Head>
        <div className="lst">
          {P.slice(0, 3).map((p, i) => <button key={p.name} type="button" className="li"><Avatar who={p} /><span className="tx"><b className="cut">{p.name}</b><small>Direct + Goa Trip</small></span><Balance v={[130000, -110050, 0][i]} /></button>)}
          <SwipeRow name="Meera Iyer" actions={[{ label: 'Remind', icon: 'bell', onClick: () => toast('Reminded') }, { label: 'Settle', icon: 'check-circle', onClick: () => toast('Settle') }]}><button type="button" className="li" onClick={() => toast('Opened')}><Avatar who={P[3]} /><span className="tx"><b className="cut">Meera Iyer</b></span></button></SwipeRow>
          <Switch icon="bell" label="Bill changes" note="Alerts on this phone" on={on} onChange={setOn} />
          <CheckRow lead={<Avatar who={P[4]} />} label="Deleted user" note="Left the group" on={on} onChange={setOn} />
        </div>
        <Avatars people={P} />
        <Head>Choosing</Head>
        <Segmented id="theme" label="Appearance" value={seg} onChange={v => { setSeg(v); document.documentElement.dataset.theme = v === 'dark' ? 'dark' : 'light'; }} options={[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']]} />
        <div className="fcs">{['All', 'Needs action', 'Payments', 'Edits'].map((f, i) => <FilterChip key={f} on={i === 0} onClick={() => {}}>{f}</FilterChip>)}</div>
        <Radios label="How" value={rad} onChange={setRad} options={[{ value: 'upi', label: 'UPI', note: 'Paid in any UPI app' }, { value: 'cash', label: 'Cash', note: 'Handed over' }, { value: 'x', label: 'Not now', disabled: true }]} />
        <div className="row between"><Stepper label="shares for Asha" value={n} onChange={setN} /><MoneyInput label="Asha's share" value={money} onChange={setMoney} /></div>
        <MoneyInput label="Total" big value={money} onChange={setMoney} />
        <Tiles label="What was it for" value={cat} onPick={setCat} items={categories().slice(0, 8).map(c => ({ id: c.id, label: c.name, icon: c.icon, d3: d3For(c.icon) }))} />
        <Tiles cols={5} onPick={() => {}} items={GROUP_TYPES} />
        <Head>Fields</Head>
        <TextField label="Title" value={text} onChange={setText} placeholder="Dinner" help="Friends see this" />
        <TextField label="UPI ID" value="wrong" onChange={() => {}} error="This should look like name@bank" />
        <TextArea label="Note" value="" onChange={() => {}} placeholder="Anything to add?" />
        <Search value={text} onChange={setText} placeholder="Search people" />
        <Keypad onKey={() => {}} />
        <Head>Messages</Head>
        <Banner tone="pend" icon="clock" title="₹800 is waiting">Asha has to confirm it.</Banner>
        <Banner tone="disp" icon="alert-circle" title="Ravi has a question" action={<Btn size="sm" kind="">Open</Btn>}>His share is set aside.</Banner>
        <Problem error="The connection dropped. Try again" />
        <D3Banner n="trip" title="Planning a trip?" cta="New group" onClick={() => {}}>Make a group and split as you go.</D3Banner>
        <ReceiptRow url="/icon-512.png" onRemove={() => {}} />
        <Empty art="bill" title="No bills yet" text="Share a UPI payment or add a bill." action={<Btn size="md" icon="plus">Add bill</Btn>} />
        <Empty icon="search" title='No matches for "taxi"' text="Try a different name." />
        <ErrorState onRetry={() => {}} />
        <Skeleton /><Skeleton kind="card" /><Skeleton kind="text" />
        <Head>Swipe</Head>
        <SwipeConfirm label="Swipe to record ₹800" onDone={async () => { await wait(); setSwipes(swipes + 1); return swipes > 0; }} />
        <SwipeConfirm label="Not ready" disabled onDone={() => {}} />
        <Head>Over the page</Head>
        <div className="pair">{['sheet', 'dialog', 'date', 'conflict', 'done'].map(o => <Btn key={o} kind="b3" size="md" onClick={() => setOpen(o)}>{`Open ${o}`}</Btn>)}<Btn kind="b3" size="md" onClick={() => toast('Bill added', { icon: 'check-circle', action: 'Undo' })}>Toast</Btn></div>
      </div>
      <Sheet open={open === 'sheet'} title="Goa Trip" onClose={close}><ActionRow icon="edit" label="Edit group" note="Name, type and people" onClick={close} /><ActionRow icon="copy" label="Copy" onClick={close} /><ActionRow icon="trash" label="Delete group" danger onClick={close} /></Sheet>
      <Dialog open={open === 'dialog'} title="Delete this bill?" text="You can bring it back for 30 days." yes="Delete" danger onClose={close} onYes={async () => { await wait(); setAsks(asks + 1); if (!asks) throw { code: 'server', message: 'Could not delete it. Try again' }; }} />
      <DateSheet open={open === 'date'} value={day} onPick={setDay} onClose={close} />
      <ConflictSheet open={open === 'conflict'} by="Asha" mine={bill} latest={other} fields={billFields([bill, other], id => names[id], () => '')} onKeepMine={close} onUseLatest={close} onClose={close} />
      {open === 'done' && <Done title="₹800 recorded" text="Asha has to confirm it" onEnd={close} />}
    </>
  );
}
