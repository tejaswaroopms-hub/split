import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LinkView } from '../../shared/api';
import { fullDate, isoDate, rupees, stamp } from '../../shared/money/format';
import { answerLink, linkReceiptUrl, openLink } from '../data/actions';
import { useSave, type Save } from '../data/hooks';
import { go, type ScreenProps } from '../nav';
import { Amount, Avatar, Banner, Btn, Empty, ErrorState, haptic, Icon, MoneyInput, Problem, ReceiptRow, Segmented, Sheet, Skeleton, StatusChip, TextArea } from '../ui/kit';
import { copyText, useLoad } from './parts/profile-bits';
import { Qr } from './parts/profile-qr';

/**
 * One bill or one payment, for a friend without an account. No session and nothing is kept on this phone.
 * Only what the link itself answers is shown.
 */
type Answer = Parameters<typeof answerLink>[0];
type Saver = Save<Answer, LinkView>;
interface Part { code: string; v: LinkView; save: Saver; /** Sends an answer. The page then shows the new state. */ say: (a: Omit<Answer, 'code'>, said: string) => Promise<boolean> }

const nameIn = (v: LinkView) => (id: string) => (id === v.you.id ? 'You' : v.people.find(p => p.id === id)?.name ?? 'Someone');
const faceIn = (v: LinkView, id: string) => v.people.find(p => p.id === id) ?? { name: '?', color: 3 };

export default function Open({ id: code }: ScreenProps) {
  const q = useLoad(() => openLink(code), code);
  const save = useSave(answerLink);
  const top = useRef<HTMLElement>(null);
  /** What the last answer did. It is part of the page, because a message at the bottom would cover the buttons. */
  const [done, setDone] = useState('');
  const { data: v, error, loading, reload } = q;
  useEffect(() => {
    // Someone may have changed the bill while this page was in the background.
    const look = () => { if (document.visibilityState === 'visible') void reload(); };
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [reload]);
  // The bill moved while it was being read: show the new one, and why the answer was not taken.
  useEffect(() => { if (save.error && ['conflict', 'gone'].includes(save.error.code)) void reload(); }, [save.error]);
  const say: Part['say'] = async (a, said) => {
    setDone('');
    const next = await save.run({ code, ...a });
    if (!next) { haptic.error(); return false; }
    q.put(next);
    haptic.success();
    setDone(said);
    top.current?.closest('main')?.scrollTo({ top: 0 });
    return true;
  };
  const gone = error && ['gone', 'not-found'].includes(error.code);
  const joined = gone && /on Split now/i.test(error.message);
  return (
    <>
      <header ref={top} className="row s2 pad" style={{ height: 56, flex: 'none' }}><span className="mark tiny edge" aria-hidden="true">s</span><b className="t4">split</b><span className="mu grow cut" style={{ textAlign: 'right' }}>Shared with a private link</span></header>
      <div role="status" className="pad">{done && v && <div style={{ paddingBottom: 12 }}><Banner tone="owed" icon="check-circle" title={done} /></div>}</div>
      {v ? <>{error && !gone && <div className="pad" style={{ paddingBottom: 12 }}><Banner tone="info" icon="wifi-off" title="Not up to date">{error.message}</Banner></div>}{v.kind === 'payment' && v.payment ? <PaymentPart code={code} v={v} save={save} say={say} /> : v.bill ? <BillPart code={code} v={v} save={save} say={say} /> : null}</>
        : <div className="pad" style={{ margin: loading ? undefined : 'auto 0', paddingBlock: 16 }}>
          {loading ? <Skeleton kind="page" /> : gone
            ? <><h1 className="sr">Shared bill</h1><Empty icon={joined ? 'user' : 'link'} title={joined ? 'You are on Split now' : 'This link has stopped working'} text={joined ? 'Sign in to see this bill with all your others.' : 'It may have expired or been cancelled. Ask your friend for a new one.'} action={joined ? <Btn size="md" onClick={() => go('/')}>Open Split</Btn> : undefined} /></>
            : <><h1 className="sr">Shared bill</h1><ErrorState title="This did not open" error={error} onRetry={() => void reload()} /></>}
        </div>}
    </>
  );
}

const Fine = ({ v, from }: { v: LinkView; from: string }) => (
  <section className="stack">
    <Banner tone="paid" icon="shield" title="Split never moves money">It only keeps a record. It never asks for a UPI PIN, a card or a password.</Banner>
    <p className="mu">This page shows only this one {v.kind === 'bill' ? 'bill' : 'payment'}. It works until {fullDate(isoDate(new Date(v.expiresAt)))}. Anyone who has the link can answer as {v.you.name}, so keep it to yourself.</p>
    <p className="mu">Want to keep all your shared bills in one place? Ask {from} to invite you.</p>
    <button type="button" className="lk" style={{ justifySelf: 'start' }} onClick={() => go('/')}>See what Split does<Icon n="chevron" s={18} /></button>
  </section>
);
const Note = ({ children }: { children: string }) => <p className="box bm" style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-line' }}>{children}</p>;
const Rows = ({ title, children }: { title: string; children: ReactNode }) => <section className="stack s2"><h2 className="t4">{title}</h2><ul className="lst">{children}</ul></section>;

/* ---------- a bill ---------- */

function BillPart({ code, v, save, say }: Part) {
  const b = v.bill!;
  const me = v.you.id;
  const name = nameIn(v);
  const [sheet, setSheet] = useState<'' | 'dispute' | 'question' | 'paid'>('');
  const [text, setText] = useState('');
  const share = b.shares[me] ?? 0;
  const mine = b.disputes.find(d => d.by === me && d.state === 'open');
  const reply = mine?.kind ?? b.replies[me];
  const owe = v.owe ?? [];
  const paid = v.paid ?? [];
  const maker = name(b.createdBy);
  const open = (s: typeof sheet) => { save.clear(); setSheet(s); };
  const send = async () => {
    if (!text.trim()) return haptic.error();
    if (await say({ reply: sheet as 'dispute' | 'question', text: text.trim(), version: b.version }, `Sent to ${maker}`)) { setText(''); setSheet(''); }
  };
  const accept = () => void say({ reply: 'accept', version: b.version }, 'You accepted your share');
  const state = {
    waiting: `Is this right? Tell ${maker}.`,
    review: 'This bill has changed since you accepted it. Please check it again.',
    accepted: 'You accepted this bill. You can still ask or dispute.',
    dispute: 'You disputed this bill. Your share is set aside until it is sorted out.',
    question: `You asked a question. ${maker} can answer here.`,
  }[reply ?? 'waiting'];
  return (
    <>
      <div className="pad stack s6" style={{ paddingBlock: '4px 24px' }}>
        <div className="stack s2"><p className="lede">Hi {v.you.name}, {maker} added you to a bill.</p><h1 className="t1">{b.title}</h1><p className="mu">{[fullDate(b.date), v.groupName].filter(Boolean).join(' · ')}</p></div>
        <section className="hero" aria-label="Your share">
          <div><span className="l">Your share</span><div className="big num" style={{ overflowWrap: 'anywhere' }}>{rupees(share)}</div><span className="l num">of {rupees(b.total)} in total</span></div>
          <p className="bm">{state}</p>
        </section>

        {(owe.length > 0 || paid.length > 0) && (
          <section className="stack">
            <h2 className="t4">What you owe</h2>
            {owe.map(o => <Owed key={o.to} to={name(o.to)} amount={o.amount} upi={o.upi} />)}
            {paid.map((p, i) => <div key={i} className="card stack s2"><div className="row between wrap"><b className="bl" style={{ overflowWrap: 'anywhere' }}>You said you paid {name(p.to)} <Amount v={p.amount} /></b><StatusChip payment={p.status} /></div><p className="mu">{{ pending: `It stays pending until ${name(p.to)} confirms it.`, confirmed: `${name(p.to)} confirmed it. Thank you.`, rejected: `${name(p.to)} has not received it. Talk to them, then tell us again.`, cancelled: 'This was cancelled.' }[p.status]}</p></div>)}
            {owe.length > 0 && <Btn kind="b3" wide icon="handshake" onClick={() => open('paid')}>I already paid</Btn>}
          </section>
        )}
        {!owe.length && !paid.length && reply !== 'dispute' && <Banner tone="paid" icon="check-circle" title="You have nothing to pay for this bill" />}

        <Rows title="Who paid">{b.payers.map(p => <Who key={p.id} v={v} id={p.id} amount={p.amount} />)}</Rows>
        <Rows title="Each share">{b.participants.map(p => <Who key={p} v={v} id={p} amount={b.shares[p] ?? 0} />)}</Rows>
        {b.note && <section className="stack s2"><h2 className="t4">Note</h2><Note>{b.note}</Note></section>}
        {b.receiptId && <ReceiptRow url={linkReceiptUrl(code)} />}
        {!!v.comments?.length && <section className="stack s2"><h2 className="t4">Messages</h2>{v.comments.map(c => <div key={c.id} className={`bub ${c.by === me ? 'me' : ''}`} style={{ overflowWrap: 'anywhere' }}><small>{name(c.by)} · {stamp(c.at)}</small>{c.text}</div>)}</section>}
        <Fine v={v} from={maker} />
      </div>
      <div className="foot stick">
        {!sheet && <Problem error={save.error} />}
        {reply !== 'accepted' && <Btn wide icon="check" busy={save.busy && !sheet} onClick={accept}>{reply === 'dispute' ? 'It is fine now, accept' : 'Accept'}</Btn>}
        <div className="pair"><Btn kind="b3" size="md" wide icon="alert-circle" disabled={save.busy} onClick={() => open('dispute')}>{reply === 'dispute' ? 'Write more' : 'Dispute'}</Btn><Btn kind="b3" size="md" wide icon="help" disabled={save.busy} onClick={() => open('question')}>Ask</Btn></div>
      </div>
      <Sheet open={sheet === 'dispute' || sheet === 'question'} title={sheet === 'question' ? 'Ask a question' : 'What is wrong?'} onClose={() => setSheet('')}>
        <form className="stack s4" noValidate onSubmit={e => { e.preventDefault(); void send(); }}>
          <TextArea label={sheet === 'question' ? `Your question to ${maker}` : 'Say what is wrong'} value={text} onChange={setText} placeholder={sheet === 'question' ? 'What was this for?' : 'I only had a coffee'} help={sheet === 'question' ? 'Your share still counts' : 'Your share is set aside until this is sorted out'} />
          <Problem error={save.error} />
          <Btn type="submit" wide disabled={!text.trim()} busy={save.busy}>Send</Btn>
        </form>
      </Sheet>
      <Sheet open={sheet === 'paid'} title="I already paid" onClose={() => setSheet('')}>{sheet === 'paid' && <Paid v={v} save={save} say={say} onDone={() => setSheet('')} />}</Sheet>
    </>
  );
}

const Who = ({ v, id, amount }: { v: LinkView; id: string; amount: number }) => <li className="li" style={{ minHeight: 56 }}><Avatar who={faceIn(v, id)} size="s" /><span className="tx"><b className="cut">{nameIn(v)(id)}</b></span><b className="num bl">{rupees(amount)}</b></li>;

function Owed({ to, amount, upi }: { to: string; amount: number; upi?: string }) {
  const [qr, setQr] = useState(false);
  return (
    <div className="card stack">
      <div className="row between"><b className="bl grow" style={{ overflowWrap: 'anywhere' }}>You owe {to}</b><Amount v={amount} className="t3 tx-w" /></div>
      {upi ? <>
        <div className="row"><span className="grow"><span className="mu" style={{ display: 'block' }}>UPI ID</span><b className="bl" style={{ overflowWrap: 'anywhere' }}>{upi}</b></span><Btn kind="b3" size="sm" icon="copy" label={`Copy the UPI ID of ${to}`} onClick={() => void copyText(upi, 'UPI ID copied')}>Copy</Btn></div>
        {qr && <div style={{ display: 'grid', justifyItems: 'center' }}><Qr upi={upi} name={to} size={176} /></div>}
        <button type="button" className="lk" style={{ justifySelf: 'start' }} aria-expanded={qr} onClick={() => setQr(!qr)}><Icon n="qr" s={18} />{qr ? 'Hide QR code' : 'Show QR code'}</button>
        <p className="mu">Pay in any UPI app, then tell {to} here. Check the name in your UPI app before you pay.</p>
      </> : <p className="mu">Pay {to} in cash or by UPI, then tell them here.</p>}
    </div>
  );
}

function Paid({ v, save, say, onDone }: Pick<Part, 'v' | 'save' | 'say'> & { onDone: () => void }) {
  const owe = v.owe ?? [];
  const name = nameIn(v);
  const [to, setTo] = useState(owe[0]?.to ?? '');
  const due = owe.find(o => o.to === to)?.amount ?? 0;
  const [amount, setAmount] = useState(due);
  const [how, setHow] = useState<'upi' | 'cash'>('upi');
  const bad = amount <= 0 ? 'Enter an amount' : amount > due ? `You owe ${rupees(due)} for this bill` : '';
  const send = async () => { if (bad) return haptic.error(); if (await say({ reply: 'paid', to, amount, method: how }, `Sent to ${name(to)} to confirm`)) onDone(); };
  return (
    <form className="stack s4" noValidate onSubmit={e => { e.preventDefault(); void send(); }}>
      {owe.length > 1 ? <div className="stack s2"><span className="lb" style={{ margin: 0 }}>Who did you pay?</span><Segmented id="to" label="Who did you pay" value={to} onChange={t => { setTo(t); setAmount(owe.find(o => o.to === t)!.amount); }} options={owe.map(o => [o.to, name(o.to)])} /></div> : <p className="lede">You paid {name(to)}.</p>}
      <div className="stack s2"><span className="lb" style={{ margin: 0 }}>How much?</span><MoneyInput big label="Amount you paid" value={amount} onChange={setAmount} wrong={!!bad} describedBy="paid-note" /><div id="paid-note">{bad && <Problem error={bad} />}</div></div>
      <div className="stack s2"><span className="lb" style={{ margin: 0 }}>How?</span><Segmented id="how" label="How did you pay" value={how} onChange={setHow} options={[['upi', 'UPI'], ['cash', 'Cash']]} /></div>
      <p className="mu">This records a payment you made elsewhere. It stays pending until {name(to)} confirms it.</p>
      <Problem error={save.error} />
      <Btn type="submit" wide busy={save.busy}>{amount > 0 ? `I paid ${rupees(amount)}` : 'Send'}</Btn>
    </form>
  );
}

/* ---------- a payment to confirm ---------- */

function PaymentPart({ code, v, save, say }: Part) {
  const p = v.payment!;
  const from = nameIn(v)(p.from);
  const [no, setNo] = useState(false);
  const [text, setText] = useState('');
  const answer = async (confirm: boolean) => { if (await say({ reply: confirm ? 'confirm' : 'reject', text: confirm ? undefined : text.trim() || undefined, version: p.version }, `${from} will see your answer`)) setNo(false); };
  const waiting = p.status === 'pending';
  return (
    <>
      <div className="pad stack s6" style={{ paddingBlock: '4px 24px' }}>
        <div className="stack s2"><p className="lede">Hi {v.you.name}, {from} says they paid you.</p><h1 className="t1">{waiting ? `Did you receive ${rupees(p.amount)}?` : p.status === 'confirmed' ? 'You confirmed this payment' : 'You have not received this'}</h1></div>
        <section className="hero" aria-label="The payment">
          <div><span className="l">{from} to you</span><div className="big num" style={{ overflowWrap: 'anywhere' }}>{rupees(p.amount)}</div><span className="l">{p.method === 'upi' ? 'By UPI' : 'In cash'}, {fullDate(p.date)}</span></div>
          <p className="bm">{waiting ? 'Check your bank account or your cash first. The balance changes only if you confirm.' : p.status === 'confirmed' ? 'The balance between you is updated.' : `The balance has not changed. Talk to ${from}.`}</p>
        </section>
        {p.note && <section className="stack s2"><h2 className="t4">Note</h2><Note>{p.note}</Note></section>}
        {p.receiptId && <div className="stack s2"><ReceiptRow url={linkReceiptUrl(code)} /><p className="mu">A picture is not proof. Look at your own account.</p></div>}
        <Fine v={v} from={from} />
      </div>
      {waiting && <div className="foot stick">{!no && <Problem error={save.error} />}<Btn wide icon="check" busy={save.busy && !no} onClick={() => void answer(true)}>Confirm received</Btn><Btn kind="b3" wide disabled={save.busy} onClick={() => { save.clear(); setNo(true); }}>Not received</Btn></div>}
      <Sheet open={no} title="Not received?" onClose={() => setNo(false)}>
        <form className="stack s4" noValidate onSubmit={e => { e.preventDefault(); void answer(false); }}>
          <p className="lede">{from} will see that the money has not reached you. Nothing else changes.</p>
          <TextArea label="Add a message (optional)" value={text} onChange={setText} maxLength={300} />
          <Problem error={save.error} />
          <Btn type="submit" wide busy={save.busy}>Say not received</Btn>
        </form>
      </Sheet>
    </>
  );
}
