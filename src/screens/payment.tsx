import { useState } from 'react';
import type { PaymentDetail } from '../../shared/api';
import { fullDate, rupees, rupeesExact } from '../../shared/money/format';
import { cancelPayment, decidePayment, makePaymentLink } from '../data/actions';
import { useQuery, useReceipt, useSave, useSync } from '../data/hooks';
import { go, type ScreenProps } from '../nav';
import { Banner, Bar, Btn, Empty, ErrorState, haptic, Head, Icon, Problem, ReceiptRow, Rise, Sheet, Skeleton, StatusChip, SwipeConfirm, TextField, toast } from '../ui/kit';
import { changesOf, Face, Facts, GuestLink, Steps, useLoudSave, useNames, type Names, type Step } from './parts/bills-bits';

/** One recorded payment. Only the receiver can say that the money came. */
export default function PaymentScreen({ id }: ScreenProps) {
  const q = useQuery<PaymentDetail>(`/payments/${id}`);
  if (q.data) return <Shown d={q.data} />;
  return (
    <>
      <Bar title="Payment" />
      {q.error ? <div className="pad" style={{ margin: 'auto 0' }}>{['not-found', 'not-allowed'].includes(q.error.code) ? <Empty art="search" title="Payment not found" text="It may have been removed, or it is not yours to see." action={<Btn kind="b3" size="md" onClick={() => go('/')}>Go home</Btn>} />
        : <ErrorState error={q.error} busy={q.loading} onRetry={() => void q.reload()} />}</div>
        : <div className="pad" style={{ paddingTop: 12 }}><Skeleton kind="page" /></div>}
    </>
  );
}

function sentence(h: PaymentDetail['history'][number], n: Names): Step {
  const who = n.name(h.by);
  const at = h.after?.status;
  const text = {
    recorded: `${who} recorded ${h.after?.amount ? rupees(h.after.amount) : 'this payment'}`, confirmed: `${who} confirmed it`, rejected: `${who} said it was not received`,
    corrected: `${who} corrected it`, cancelled: `${who} cancelled it`,
  }[h.what] ?? `${who} changed something`;
  const changes = h.what === 'corrected' ? [...changesOf({ ...h.before, status: undefined } as never, { ...h.after, status: undefined } as never, n), ...(at === 'pending' && h.before?.status === 'confirmed' ? ['It has to be confirmed again'] : [])] : undefined;
  return { id: h.id, text, reason: h.reason, at: h.at, changes };
}

function Shown({ d }: { d: PaymentDetail }) {
  const { payment: p, can } = d;
  const n = useNames();
  const { online } = useSync();
  const [stop, setStop] = useState<'' | 'reject' | 'cancel'>('');
  const decide = useLoudSave(decidePayment);
  const make = useSave(makePaymentLink);
  const receipt = useReceipt(p.receiptId);
  const [from, to] = [n.name(p.from), p.to === n.me ? 'you' : n.name(p.to)];
  // The payer waits, and so does the owner of a group who wrote it down for two friends.
  const asking = p.status === 'pending' && p.to !== n.me && (p.from === n.me || p.recordedBy === n.me);
  const guest = asking && n.of(p.to).kind === 'guest';
  const why = d.history.findLast(h => h.what === p.status)?.reason;
  const where = (s: string) => (s === 'direct' ? 'Direct bills' : n.group(s));
  return (
    <>
      <Bar title="Payment" />
      <div className="pad stack s6" style={{ paddingBottom: 32 }}>
        <Rise className="hero">
          <h2 className="t4" style={{ overflowWrap: 'anywhere' }}>{from} paid {to}</h2>
          <div className="big num" style={{ fontSize: 'clamp(28px, 10vw, 40px)' }}>{rupeesExact(p.amount)}</div>
          <div className="row s2 wrap"><span className="gc"><Icon n={p.method === 'upi' ? 'smartphone' : 'cash'} />{p.method === 'upi' ? 'UPI' : 'Cash'}</span><span className="gc"><Icon n="calendar" />{fullDate(p.date)}</span></div>
        </Rise>
        <div className="row s2 wrap"><StatusChip payment={p.status} />{p.status === 'pending' && <span className="mu">Balances have not changed yet</span>}</div>
        {can.decide && (
          <Rise i={1} className="card stack">
            <div><h2 className="t4">Did you get this money?</h2><p className="mu">Check your {p.method === 'upi' ? 'bank or UPI app' : 'cash'} first. The balance changes when you confirm.</p></div>
            <SwipeConfirm key={p.version} label={`Swipe to confirm ${rupees(p.amount)}`} tapLabel={`Confirm ${rupees(p.amount)}`} disabled={!online} onDone={async () => { await decide.loud({ id: p.id, confirm: true, version: p.version }); toast('Confirmed. The balance is updated', { icon: 'check-circle' }); }} />
            <Btn kind="b4" size="md" wide disabled={!online} onClick={() => setStop('reject')}>Not received</Btn>
          </Rise>
        )}
        {asking && (
          <div className="stack">
            <Banner tone="pend" icon="clock" title={`Waiting for ${n.first(p.to)} to confirm`}>{guest ? 'They do not use Split. Send them a link to confirm.' : 'They were told. The balance changes after that.'}</Banner>
            {guest && <div className="lst"><GuestLink id={p.to} link={d.links[0]} can={online} error={make.error} make={async () => {
              const out = await make.run({ paymentId: p.id });
              return out && { url: out.url, text: p.from === n.me ? 'I recorded a payment to you in Split. Please check that you got it:' : `I recorded in Split that ${n.name(p.from)} paid you. Please check that you got it:` };
            }} /></div>}
          </div>
        )}
        {(p.status === 'rejected' || p.status === 'cancelled') && <Banner tone={p.status === 'rejected' ? 'owe' : 'info'} icon="x-circle" title={p.status === 'rejected' ? `${n.name(p.to)} did not receive it` : 'This payment was cancelled'}>{why ? `“${why}” ` : ''}It does not count in any balance.</Banner>}
        <section className="stack s2"><Head>What it is for</Head>
          <div className="lst">{p.allocations.map(a => <div key={a.scope} className="li"><span className="lead"><Icon n={a.scope === 'direct' ? 'user' : 'users'} /></span><span className="tx"><b style={{ overflowWrap: 'anywhere' }}>{where(a.scope)}</b>{a.amount < 0 && <small>Owed the other way, cleared by this payment</small>}</span><b className="bl num">{rupees(a.amount)}</b></div>)}</div>
        </section>
        {(p.note || p.upiRef) && <Facts rows={[...(p.note ? [['Note', p.note] as [string, string]] : []), ...(p.upiRef ? [['UPI reference', p.upiRef] as [string, string]] : [])]} />}
        {p.receiptId && receipt.error?.code !== 'not-found' && <ReceiptRow url={receipt.url} missing={receipt.error ? 'It could not be opened' : undefined} />}
        {(can.correct || can.cancel) && <div className={can.correct && can.cancel ? 'pair' : 'stack'}>{can.correct && <Btn kind="b3" size="md" icon="edit" onClick={() => go(`/settle?correct=${p.id}`)}>Correct</Btn>}{can.cancel && <Btn kind="b4" size="md" onClick={() => setStop('cancel')}>Cancel payment</Btn>}</div>}
        <section className="stack"><Head>History</Head><Steps list={d.history.map(h => sentence(h, n))} /></section>
        <p className="row s2 mu"><Face id={p.recordedBy} size="s" /><span className="grow">Recorded by {p.recordedBy === n.me ? 'you' : n.name(p.recordedBy)}. Split does not move money or check it with a bank.</span></p>
      </div>
      <Stop d={d} how={stop} onClose={() => setStop('')} />
    </>
  );
}

function Stop({ d: { payment: p }, how, onClose }: { d: PaymentDetail; how: '' | 'reject' | 'cancel'; onClose: () => void }) {
  const n = useNames();
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const reject = useSave(decidePayment);
  const cancel = useSave(cancelPayment);
  const no = how === 'reject';
  const save = no ? reject : cancel;
  const send = async () => {
    setTried(true);
    if (!no && !reason.trim()) return haptic.error();
    const ok = no ? await reject.run({ id: p.id, confirm: false, version: p.version, ...(reason.trim() ? { reason: reason.trim() } : {}) }) : await cancel.run({ id: p.id, reason: reason.trim() });
    if (!ok) return haptic.error();
    setReason(''); setTried(false);
    onClose();
    toast(no ? `${n.first(p.from)} was told it did not arrive` : 'Payment cancelled', { icon: 'check-circle' });
  };
  return (
    <Sheet open={!!how} title={no ? 'Not received?' : 'Cancel this payment?'} onClose={onClose}>
      <form className="stack s4" onSubmit={e => { e.preventDefault(); void send(); }}>
        <p className="lede">{p.status === 'confirmed' ? 'The balance goes back to what it was before this payment. The record stays in the history.' : 'The balance stays as it is. The record stays in the history.'}</p>
        <TextField label={no ? 'Reason (optional)' : 'Reason'} value={reason} maxLength={300} autoComplete="off" placeholder={no ? 'Nothing in my bank yet' : 'Recorded twice'} onChange={setReason} error={!no && tried && !reason.trim() ? 'Say why you are cancelling it' : undefined} />
        <Problem error={save.error} />
        <Btn kind="b5" wide type="submit" busy={save.busy}>{no ? 'Not received' : 'Cancel payment'}</Btn>
      </form>
    </Sheet>
  );
}
