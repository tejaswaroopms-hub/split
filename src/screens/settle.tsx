import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { Page, Payment, PaymentDetail, PaymentInput, Snapshot, Transfer } from '../../shared/api';
import { fullDate, isoDate, niceDate, rupees, today } from '../../shared/money/format';
import { sum } from '../../shared/money/split';
import type { Paise } from '../../shared/money/types';
import { correctPayment, recordPayment } from '../data/actions';
import { uploadImage } from '../data/outbox';
import { clearDraft, useDraft, type Draft } from '../data/draft';
import { useBlobUrl, usePeople, useQuery, useReceipt, useSnapshot, useSync } from '../data/hooks';
import { back, go, type ScreenProps } from '../nav';
import { groupType } from '../ui/categories';
import { Balance, Banner, Bar, Btn, CheckRow, DateSheet, Done, Empty, ErrorState, Icon, MoneyInput, ReceiptRow, Rise, Search, Segmented, Skeleton, SwipeConfirm, TextField, toast } from '../ui/kit';
import { AddReceipt, copyText, Face, useLoudSave, useNames } from './parts/bills-bits';
import { openTo, owedInAll, planOf, samePayment, waitingBetween } from './parts/bills-pay';

const UpiQr = lazy(() => import('../ui/UpiQr'));

/** Record a payment made elsewhere. With ?correct=ID it corrects one that was recorded before. */
export default function Settle({ query }: ScreenProps) {
  const snap = useSnapshot();
  const draft = useDraft();
  const fixId = query.get('correct');
  const q = useQuery<PaymentDetail>(fixId ? `/payments/${fixId}` : null);
  // Correct the newest version, never a saved copy that is still being checked.
  const [asked, setAsked] = useState(!fixId);
  useEffect(() => { if (fixId) void q.reload().then(() => setAsked(true)); }, []);
  const title = fixId ? 'Correct payment' : 'Settle up';
  if (fixId && !q.data && q.error) return <><Bar title={title} /><div className="pad" style={{ margin: 'auto 0' }}><ErrorState error={q.error} onRetry={() => void q.reload()} /></div></>;
  if (!snap || draft === undefined || !asked || (fixId && !q.data)) return <><Bar title={title} /><div className="pad" style={{ paddingTop: 12 }}><Skeleton n={5} /></div></>;
  if (q.data && !q.data.can.correct) return <><Bar title={title} /><div className="pad" style={{ margin: 'auto 0' }}><Empty icon="lock" title="You cannot correct this payment" text="Only the person who recorded it can, while it is pending or confirmed." action={<Btn size="md" onClick={() => go(`/payment/${fixId}`, { replace: true })}>Open the payment</Btn>} /></div></>;
  const [payer, person, scope] = ['payer', 'person', 'scope'].map(k => query.get(k));
  if (payer && person && scope) return <Between snap={snap} from={payer} to={person} scope={scope} />;
  const receipt = !fixId && query.has('receipt') && draft?.use === 'repayment' ? draft : null;
  return <Form snap={snap} fix={q.data} receipt={receipt} waiting={!fixId && !receipt && draft?.use === 'repayment' ? draft : null} person={query.get('person')} scope={query.get('scope')} />;
}

interface FormProps { snap: Snapshot; fix?: PaymentDetail; receipt: Draft | null; waiting: Draft | null; person: string | null; scope: string | null }
function Form({ snap, fix: fixing, receipt, waiting, person, scope }: FormProps) {
  const n = useNames();
  const { me } = n;
  const { online } = useSync();
  // The payment as it was when correcting began. A newer one is refused by the server.
  const [fix] = useState(fixing?.payment);
  const payee = receipt?.facts.payee;
  const [who, setWho] = useState(() => {
    if (fix) return fix.from === me ? fix.to : fix.from;
    const wanted = person ?? receipt?.personId;
    if (wanted && snap.people.some(p => p.id === wanted)) return wanted;
    const same = payee ? snap.people.filter(p => p.name.trim().toLowerCase() === payee.name.trim().toLowerCase()) : [];
    return same.length === 1 ? same[0].id : '';
  });
  const open = useMemo(() => (who ? openTo(snap, me, who, fix) : {}), [snap, who, me, fix]);
  const all = Object.keys(open).filter(s => open[s] !== 0);
  const [picked, setPicked] = useState<string[] | null>(fix ? fix.allocations.map(a => a.scope) : null);
  // Until something is chosen: the one asked for, or every open balance.
  const scopes = picked ? picked.filter(s => all.includes(s)) : scope && all.includes(scope) ? [scope] : all;
  const [typedAmount, setAmount] = useState<Paise | null>(fix?.amount ?? receipt?.facts.amount ?? null);
  const [typed, setTyped] = useState<Record<string, Paise> | null>(fix && fix.allocations.length > 1 && fix.allocations.every(a => a.amount > 0) ? Object.fromEntries(fix.allocations.map(a => [a.scope, a.amount])) : null);
  const [method, setMethod] = useState<'upi' | 'cash'>(fix?.method ?? 'upi');
  const [date, setDate] = useState(fix?.date ?? receipt?.facts.date ?? today());
  const [note, setNote] = useState(fix?.note ?? '');
  const [reason, setReason] = useState('');
  const [image, setImage] = useState<Blob | undefined>(receipt?.image);
  const [receiptId, setReceiptId] = useState(fix?.receiptId);
  const [cal, setCal] = useState(false);
  const [qr, setQr] = useState(false);
  const [done, setDone] = useState<{ id: string; title: string; text: string } | null>(null);
  const record = useLoudSave(recordPayment);
  const correct = useLoudSave(async (i: Parameters<typeof correctPayment>[0] & { image?: Blob }, t) => {
    const { image: file, ...rest } = i;
    return correctPayment(file ? { ...rest, payment: { ...rest.payment, receiptId: await uploadImage(file, t.imageId) } } : rest, t);
  });

  const base = { me, who, open, scopes, typed, name: who ? n.first(who) : '', payer: fix?.from };
  const full = planOf({ ...base, amount: 0 });
  const amount = typedAmount ?? full.due;
  const plan = planOf({ ...base, amount });
  const { from, to } = plan;
  const payment: PaymentInput = { from, to, amount, method, date, allocations: plan.parts, ...(note.trim() ? { note: note.trim() } : {}), ...(receiptId ? { receiptId } : {}), ...((fix?.upiRef ?? receipt?.facts.ref) ? { upiRef: (fix?.upiRef ?? receipt?.facts.ref)! } : {}) };
  const problem = plan.problem ?? (fix && !image && samePayment(fix, payment) ? 'Nothing has changed yet' : fix && !reason.trim() ? 'Say why you are correcting it' : !online ? 'Recording a payment needs a connection' : undefined);
  const wrongWay = payee && who && plan.due > 0 && (payee.direction === 'received') !== (to === me);
  const said = `${n.first(from)} paid ${to === me ? 'you' : n.first(to)}`;
  const place = (s: string) => (s === 'direct' ? 'Direct bills' : n.group(s));
  const words = (v: Paise) => (v === 0 ? 'Settled' : `${v > 0 === (from === me) ? 'You owe' : 'Owes you'} ${rupees(v)}`);

  const choose = (id: string) => { setWho(id); setPicked(null); setTyped(null); if (!receipt) setAmount(null); };
  const save = async () => {
    if (problem) throw { code: 'invalid', message: problem };
    if (fix) {
      await correct.loud({ id: fix.id, version: fix.version, reason: reason.trim(), payment, image });
      toast('Payment corrected', { icon: 'check-circle' });
      return back(`/payment/${fix.id}`);
    }
    const out = await record.loud({ payment, image });
    if (receipt) void clearDraft();
    setDone({ id: out.payment.id, title: `${rupees(amount)} recorded`, text: out.payment.status === 'confirmed' ? `${said}. It is confirmed because you received it.` : `Waiting for ${n.first(to)} to confirm` });
  };

  if (done) return <><Bar title="Settle up" /><Done title={done.title} text={done.text} onEnd={() => go(`/payment/${done.id}`, { replace: true })} /></>;
  if (!who) return <Choose snap={snap} payee={payee?.name} waiting={waiting} onPick={choose} />;
  const pending = waitingBetween(snap, who, fix?.id);
  const upi = to !== me ? n.of(to).upi : undefined;
  return (
    <>
      <Bar title={fix ? 'Correct payment' : 'Settle up'} />
      <div className="pad stack s6" style={{ paddingBlock: '8px 12px' }}>
        <Rise className="hero wash">
          <p className="l ctr">Record a payment made elsewhere</p>
          <div className="pays">
            <span className="who"><Face id={from} size="l" /><span className="cut">{n.first(from)}</span></span>
            <span className="mid" style={{ color: 'inherit' }}><Icon n="arrow-right" /><span>{from === me ? 'you paid' : 'paid you'}</span></span>
            <span className="who"><Face id={to} size="l" /><span className="cut">{n.first(to)}</span></span>
          </div>
          {plan.due > 0 && <p className="t4 ctr num" style={{ overflowWrap: 'anywhere' }}>{said} {rupees(amount)}</p>}
        </Rise>
        {!fix && <button type="button" className="lk" style={{ marginBlock: -16 }} onClick={() => choose('')}>Choose someone else</button>}
        {pending.length > 0 && <Banner tone="pend" icon="clock" title="A payment is already waiting" action={<Btn kind="" size="sm" onClick={() => go(`/payment/${pending[0].id}`)}>Open</Btn>}>{pending.map(p => `${p.from === me ? 'You' : n.first(who)} paid ${rupees(p.amount)}`).join('. ')}. Do not record it twice.</Banner>}
        {wrongWay && <Banner tone="pend" icon="alert-triangle" title="Check the direction">The receipt says the money was {payee.direction === 'received' ? 'received by you' : 'sent by you'}. Choose the balance it was for.</Banner>}
        {fix && from === me && fix.status === 'confirmed' && <Banner tone="pend" icon="refresh" title={`${n.first(to)} has to confirm it again`}>Until then this payment does not count.</Banner>}
        {all.length ? (
          <>
            <section className="stack s2" aria-labelledby="for">
              <h2 className="t4" id="for">What is it for?</h2>
              <div className="lst">{all.map(s => <CheckRow key={s} lead={<span className="lead"><Icon n={s === 'direct' ? 'user' : groupType(snap.groups.find(g => g.id === s)?.type ?? 'other').icon} /></span>} label={place(s)} note={open[s] > 0 ? `You owe ${rupees(open[s])}` : `Owes you ${rupees(open[s])}`} on={scopes.includes(s)}
                onChange={on => { setPicked(on ? [...scopes, s] : scopes.filter(x => x !== s)); setTyped(null); if (!receipt && !fix) setAmount(null); }} />)}</div>
            </section>
            <section className="stack s2">
              <div className="row between" style={{ minHeight: 48 }}><h2 className="t4">Amount</h2>{plan.due > 0 && amount !== plan.due && <button type="button" className="lk num" onClick={() => { setAmount(plan.due); setTyped(null); }}>Max {rupees(plan.due)}</button>}</div>
              <MoneyInput big label="Amount in rupees" value={amount} wrong={amount > plan.due} describedBy="amount-note" disabled={!plan.due} onChange={v => { setAmount(v); setTyped(null); }} />
              <p id="amount-note" className={`mu num ${amount > plan.due && plan.due ? 'tx-w' : ''}`} role="status">{plan.due && amount > plan.due ? plan.problem : amount === plan.due && amount ? 'This settles it in full' : amount ? `Part payment. ${rupees(plan.due - amount)} is left` : ''}</p>
            </section>
            {plan.parts.length + plan.free.length > 0 && (
              <section className="box" aria-labelledby="left">
                <h2 className="t4" id="left">What is left after this</h2>
                {scopes.map(s => {
                  const v = plan.parts.find(a => a.scope === s)?.amount ?? 0;
                  return (
                    <div key={s} className="row between"><span className="grow"><b className="bm" style={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>{place(s)}</b><span className="mu num" style={{ display: 'block' }}>Now: {words(plan.owes[s])}</span><span className="mu num" style={{ display: 'block' }}>After: {words(plan.owes[s] - v)}</span></span>
                      {plan.free.includes(s) ? <MoneyInput label={`Part for ${place(s)}`} value={v} describedBy="parts-note" wrong={v > plan.owes[s] || plan.left !== 0} onChange={x => setTyped({ ...Object.fromEntries(plan.free.map(y => [y, plan.parts.find(a => a.scope === y)?.amount ?? 0])), [s]: x })} /> : <b className="bm num">{v < 0 ? 'Cleared' : rupees(v)}</b>}</div>
                  );
                })}
                {plan.free.length > 0 && typed && <div className="row between" style={{ minHeight: 48 }}><span id="parts-note" className={`mu num ${plan.left ? 'tx-w' : 'tx-o'}`} role="status">{plan.left > 0 ? `${rupees(plan.left)} still to place` : plan.left < 0 ? `${rupees(plan.left)} too much` : 'Adds up'}</span><button type="button" className="lk" onClick={() => setTyped(null)}>Do it for me</button></div>}
                {from === me && <p className="mu">Balances change only after {n.first(to)} confirms.</p>}
              </section>
            )}
            {from === me && !fix && (
              <section className="card stack">
                <Banner tone="info" icon="info" title="Split does not move money">Pay in your UPI app or in cash first.</Banner>
                {upi ? (
                  <>
                    <div className="row between"><span className="grow"><span className="mu" style={{ display: 'block' }}>UPI ID of {n.first(to)}</span><b className="bl" style={{ overflowWrap: 'anywhere' }}>{upi}</b></span><Btn kind="b3" size="sm" icon="copy" label="Copy UPI ID" onClick={() => void copyText(upi, 'UPI ID copied')}>Copy</Btn></div>
                    <Btn kind="b3" size="md" icon="qr" onClick={() => setQr(!qr)}>{qr ? 'Hide QR code' : 'Show QR code'}</Btn>
                    {qr && <div style={{ display: 'grid', justifyItems: 'center', gap: 8 }}><Suspense fallback={<div style={{ height: 200 }} />}><UpiQr upi={upi} name={n.name(to)} size={200} /></Suspense><p className="mu ctr">Scan it with any UPI app on another phone.</p></div>}
                  </>
                ) : <p className="mu">{n.first(to)} has not added a UPI ID to Split.</p>}
              </section>
            )}
            <section className="stack s4">
              <div className="stack s2"><h2 className="t4">How was it paid?</h2><Segmented id="pay" label="How was it paid?" value={method} options={[['upi', 'UPI'], ['cash', 'Cash']]} onChange={setMethod} /></div>
              <div><span className="lb" aria-hidden="true">Date paid</span><button type="button" className="fld" aria-label={`Date paid: ${fullDate(date)}. Change`} onClick={() => setCal(true)}><span>{niceDate(date)}</span><Icon n="calendar" /></button></div>
              <TextField label="Note (optional)" value={note} maxLength={500} autoComplete="off" placeholder="Paid at dinner" onChange={setNote} />
              <Proof image={image} id={receiptId} onImage={i => { setImage(i); setReceiptId(undefined); }} />
              {fix && <TextField label="Reason for the correction" value={reason} maxLength={300} autoComplete="off" placeholder="Typed the wrong amount" onChange={setReason} help="Both of you can read it." />}
            </section>
          </>
        ) : <Empty art="done" title="Nothing to settle" text={pending.length ? 'Everything between you is waiting to be confirmed.' : `You and ${n.first(who)} are settled up.`} action={<Btn kind="b3" size="md" icon="plus" onClick={() => go(`/add?person=${who}`)}>Add a bill</Btn>} />}
      </div>
      {all.length > 0 && (
        <div className="foot">
          {problem && <p className="mu ctr num" role="status">{problem}</p>}
          <SwipeConfirm label={problem ? 'Not ready yet' : fix ? `Swipe to correct to ${rupees(amount)}` : `Swipe to record ${rupees(amount)}`} tapLabel={fix ? 'Save the correction' : `Record that ${from === me ? 'you' : n.first(from)} paid`} disabled={!!problem} onDone={save} />
        </div>
      )}
      <DateSheet open={cal} value={date} onPick={d => setDate(d > isoDate(new Date()) ? today() : d)} onClose={() => setCal(false)} />
    </>
  );
}

/** The owner of a group writes down a payment between two friends who are not on Split. The one who got the money confirms it with a link. */
function Between({ snap, from, to, scope }: { snap: Snapshot; from: string; to: string; scope: string }) {
  const n = useNames();
  const { online } = useSync();
  const q = useQuery<{ now: Transfer[] }>(`/groups/${scope}/simplify`);
  const waits = useQuery<Page<Payment>>(`/payments?group=${scope}`);
  const [typed, setAmount] = useState<Paise | null>(null);
  const [method, setMethod] = useState<'upi' | 'cash'>('cash');
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [cal, setCal] = useState(false);
  const record = useLoudSave(recordPayment);
  if (!q.data || !waits.data) return <><Bar title="Record a payment" /><div className="pad" style={{ paddingTop: 12 }}>{q.error || waits.error ? <ErrorState error={q.error ?? waits.error} onRetry={() => { void q.reload(); void waits.reload(); }} /> : <Skeleton n={4} />}</div></>;
  const waiting = waits.data.items.filter(p => p.status === 'pending' && p.from === from && p.to === to);
  const owed = q.data.now.find(t => t.from === from && t.to === to)?.amount ?? 0;
  const due = Math.max(0, sum([owed, ...waiting.map(p => -p.amount)]));
  const amount = typed ?? due;
  const problem = !amount ? 'Enter the amount' : amount > due ? `${n.first(from)} owes only ${rupees(due)} here` : !online ? 'Recording a payment needs a connection' : undefined;
  const group = snap.groups.find(g => g.id === scope);
  const save = async () => {
    if (problem) throw { code: 'invalid', message: problem };
    const out = await record.loud({ payment: { from, to, amount, method, date, allocations: [{ scope, amount }], ...(note.trim() ? { note: note.trim() } : {}) } });
    toast('Recorded. Now send the link', { icon: 'check-circle' });
    go(`/payment/${out.payment.id}`, { replace: true });
  };
  return (
    <>
      <Bar title="Record a payment" />
      <div className="pad stack s6" style={{ paddingBlock: '8px 12px' }}>
        <Rise className="hero wash">
          <p className="l ctr">Record a payment made elsewhere</p>
          <div className="pays">
            <span className="who"><Face id={from} size="l" /><span className="cut">{n.first(from)}</span></span>
            <span className="mid" style={{ color: 'inherit' }}><Icon n="arrow-right" /><span>paid</span></span>
            <span className="who"><Face id={to} size="l" /><span className="cut">{n.first(to)}</span></span>
          </div>
          {group && <p className="l ctr" style={{ overflowWrap: 'anywhere' }}>{group.name}</p>}
        </Rise>
        {waiting.length > 0 && <Banner tone="pend" icon="clock" title="A payment is already waiting" action={<Btn kind="" size="sm" onClick={() => go(`/payment/${waiting[0].id}`)}>Open</Btn>}>{rupees(sum(waiting.map(p => p.amount)))} is not confirmed yet.</Banner>}
        {due ? (
          <>
            <Banner tone="info" icon="info" title="They are not on Split">You own the group, so you can write this down for them. It counts after {n.first(to)} confirms with a link.</Banner>
            <section className="stack s2">
              <h2 className="t4">Amount</h2>
              <MoneyInput big label="Amount in rupees" value={amount} wrong={amount > due} describedBy="amount-note" onChange={setAmount} />
              <p id="amount-note" className="mu num" role="status">{amount === due ? 'This settles it in full' : `${n.first(from)} owes ${rupees(due)} here`}</p>
            </section>
            <section className="stack s4">
              <div className="stack s2"><h2 className="t4">How was it paid?</h2><Segmented id="pay" label="How was it paid?" value={method} options={[['upi', 'UPI'], ['cash', 'Cash']]} onChange={setMethod} /></div>
              <div><span className="lb" aria-hidden="true">Date paid</span><button type="button" className="fld" aria-label={`Date paid: ${fullDate(date)}. Change`} onClick={() => setCal(true)}><span>{niceDate(date)}</span><Icon n="calendar" /></button></div>
              <TextField label="Note (optional)" value={note} maxLength={500} autoComplete="off" placeholder="Paid at dinner" onChange={setNote} />
            </section>
          </>
        ) : <Empty art="done" title="Nothing to settle" text={waiting.length ? 'Everything between them is waiting to be confirmed.' : 'They are settled up here.'} action={<Btn kind="b3" size="md" onClick={() => go('/group/' + scope)}>Open the group</Btn>} />}
      </div>
      {due > 0 && (
        <div className="foot">
          {problem && <p className="mu ctr num" role="status">{problem}</p>}
          <SwipeConfirm label={problem ? 'Not ready yet' : `Swipe to record ${rupees(amount)}`} tapLabel={`Record that ${n.first(from)} paid`} disabled={!!problem} onDone={save} />
        </div>
      )}
      <DateSheet open={cal} value={date} onPick={d => setDate(d > isoDate(new Date()) ? today() : d)} onClose={() => setCal(false)} />
    </>
  );
}

function Proof({ image, id, onImage }: { image?: Blob; id?: string; onImage: (b?: Blob) => void }) {
  const picked = useBlobUrl(image);
  const kept = useReceipt(image ? undefined : id);
  return image || id ? <ReceiptRow url={picked ?? kept.url} missing={kept.error ? 'It could not be loaded now' : undefined} onRemove={() => onImage(undefined)} /> : <AddReceipt onImage={onImage} note="Optional. A receipt does not confirm a payment" />;
}

/** People with an open balance come first. */
function Choose({ snap, payee, waiting, onPick }: { snap: Snapshot; payee?: string; waiting: Draft | null; onPick: (id: string) => void }) {
  const n = useNames();
  const people = usePeople();
  const [q, setQ] = useState('');
  const rows = useMemo(() => people.map(p => ({ p, v: -owedInAll(snap, n.me, p.id), open: snap.balances.some(b => b.from === p.id || b.to === p.id) }))
    .filter(r => r.open || (r.p.kind !== 'deleted' && !r.p.blocked)).sort((a, b) => Number(b.open) - Number(a.open) || Math.abs(b.v) - Math.abs(a.v)), [people, snap, n.me]);
  const list = rows.filter(r => r.p.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <Bar title="Settle up" />
      <div className="pad stack s4" style={{ paddingBlock: '8px 32px' }}>
        {waiting && <Banner tone="info" icon="receipt" title="A receipt is waiting" action={<Btn kind="" size="sm" onClick={() => go('/settle?receipt=1', { replace: true })}>Use it</Btn>}>{[waiting.facts.amount && rupees(waiting.facts.amount), waiting.facts.payee?.name].filter(Boolean).join(', ') || 'You read one but did not finish.'}</Banner>}
        <div className="stack s2"><h2 className="t3">Who is it with?</h2><p className="lede">Record a payment made elsewhere. Split does not move money.</p>{payee && <p className="mu">The receipt says {payee}.</p>}</div>
        {rows.length > 8 && <Search value={q} onChange={setQ} placeholder="Find a name" />}
        {!rows.length ? <Empty art="people" title="Nobody to settle with" text="Add a bill with a friend first. What you owe each other shows here." action={<Btn size="md" icon="plus" onClick={() => go('/add')}>Add bill</Btn>} />
          : !list.length ? <Empty icon="search" title="No matches" text="Try a different name." />
            : <div className="lst">{list.map(({ p, v, open }) => <button key={p.id} type="button" className="li" onClick={() => onPick(p.id)}><Face id={p.id} /><span className="tx"><b className="cut">{p.name}</b>{open && v === 0 && <small>Even in all, but not in each place</small>}</span>{(v !== 0 || !open) && <Balance v={v} />}</button>)}</div>}
      </div>
    </>
  );
}
