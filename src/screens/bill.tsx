import { useState, type ReactNode } from 'react';
import type { Bill, BillDetail, HistoryItem } from '../../shared/api';
import { fullDate, rupees, rupeesExact, stamp } from '../../shared/money/format';
import { billNets } from '../../shared/money/ledger';
import { computeSplit } from '../../shared/money/split';
import { comment, deleteBill, makeBillLink, replyToBill, resolve, restoreBill } from '../data/actions';
import { useBlobUrl, useOutbox, useQuery, useReceipt, useSave, useSync } from '../data/hooks';
import { asBill, type OutboxItem } from '../data/outbox';
import { back, go, type ScreenProps } from '../nav';
import { category } from '../ui/categories';
import { ActionRow, Banner, Bar, BillChip, Btn, Chip, Dialog, Empty, ErrorState, explain, haptic, Head, Icon, IconBtn, m, panelOf, Problem, ReceiptRow, Rise, Sheet, Skeleton, StatusChip, Tabs, TextArea, toast } from '../ui/kit';
import { changesOf, Face, Facts, GuestLink, listed, Result, Steps, useLoudSave, useNames, type Names, type Step } from './parts/bills-bits';

const Mid = ({ children }: { children: ReactNode }) => <div className="pad" style={{ margin: 'auto 0' }}>{children}</div>;

/** One bill: who paid and shares, answers, comments and everything that ever changed. */
export default function BillScreen({ id, query }: ScreenProps) {
  const { items } = useOutbox();
  const item = items.find(i => i.id === id);
  const q = useQuery<BillDetail>(item ? null : `/bills/${id}`);
  if (item) return <Unsent item={item} />;
  if (q.data) return <Saved d={q.data} tab={query.get('tab')} />;
  return (
    <>
      <Bar title="Bill" />
      {q.error ? <Mid>{['not-found', 'not-allowed'].includes(q.error.code) ? <Empty art="search" title="Bill not found" text="It may have been removed, or you are not on it." action={<Btn kind="b3" size="md" onClick={() => go('/')}>Go home</Btn>} />
        : <ErrorState error={q.error} busy={q.loading} onRetry={() => void q.reload()} />}</Mid>
        : <div className="pad" style={{ paddingTop: 12 }}><Skeleton kind="page" /></div>}
    </>
  );
}

const everyoneOn = (b: Pick<Bill, 'participants' | 'payers'>) => [...new Set([...b.participants, ...b.payers.map(p => p.id)])];

function Hero({ b, children }: { b: Bill; children?: ReactNode }) {
  const n = useNames();
  const c = category(b.category);
  const share = b.shares[n.me];
  return (
    <Rise className="hero">
      <div className="row"><span className="lead"><Icon n={c.icon} /></span><span className="grow"><h2 className="t4" style={{ overflowWrap: 'anywhere' }}>{b.title}</h2><span className="l" style={{ overflowWrap: 'anywhere' }}>{b.groupId ? n.group(b.groupId) : 'Direct'} · {fullDate(b.date)} · {c.name}</span></span></div>
      <div className="big num" style={{ fontSize: 'clamp(28px, 10vw, 40px)' }}>{rupeesExact(b.total)}</div>
      <p className="l num">{listed(b.payers.map(p => n.first(p.id)))} paid. {share === undefined ? 'You do not share this bill.' : `Your share is ${rupees(share)}.`}</p>
      {children}
    </Rise>
  );
}

/** What each person paid, their share, the result, and what they answered. */
function People({ b, answers }: { b: Bill; answers?: boolean }) {
  const n = useNames();
  const nets = billNets(b);
  // Who got the leftover paise. Only when split equally: typed amounts have none.
  const more = b.method === 'equal' ? computeSplit('equal', b.total, b.participants, {}).rounded : [];
  return (
    <div className="lst">
      {everyoneOn(b).map(id => {
        const paid = b.payers.find(p => p.id === id)?.amount;
        const open = b.disputes.find(d => d.by === id && d.state === 'open');
        const reply = open?.kind ?? b.replies[id];
        return (
          <div key={id} className="li" style={{ flexWrap: 'wrap', rowGap: 8 }}>
            <Face id={id} />
            <span className="tx"><b className="cut">{n.name(id)}</b><small className="num">{paid ? `Paid ${rupees(paid)}` : 'Did not pay'}</small></span>
            <span className="rr"><b className="num">{b.participants.includes(id) ? rupees(b.shares[id] ?? 0) : 'No share'}</b>{b.participants.includes(id) && <small className="tx-m">{more.includes(id) ? 'share, 1 paisa more' : 'share'}</small>}</span>
            <span className="row between wrap mu" style={{ width: '100%', paddingLeft: 52, rowGap: 6 }}><Result v={nets[id] ?? 0} you={id === n.me} />{answers && reply && <StatusChip reply={reply} />}</span>
          </div>
        );
      })}
    </div>
  );
}

/* ---------- a saved bill ---------- */

type Tab = 'people' | 'talk' | 'history';
function Saved({ d, tab: first }: { d: BillDetail; tab: string | null }) {
  const { bill: b, can } = d;
  const n = useNames();
  const { online } = useSync();
  const [tab, setTab] = useState<Tab>(first === 'talk' || first === 'history' ? first : 'people');
  const [menu, setMenu] = useState(false);
  const [sure, setSure] = useState(false);
  const [ask, setAsk] = useState<'dispute' | 'question' | null>(null);
  const reply = useSave(replyToBill);
  const remove = useLoudSave(deleteBill);
  const again = useSave(restoreBill);
  const gone = b.status === 'deleted';
  const open = gone ? [] : b.disputes.filter(x => x.state === 'open');
  const mine = open.find(x => x.by === n.me);
  const everyone = everyoneOn(b);
  const wanted = can.reply && !mine && ['waiting', 'review'].includes(b.replies[n.me]);
  const keeper = can.edit;
  const guests = gone ? [] : everyone.filter(p => p !== n.me && n.of(p).kind === 'guest');
  const mayLink = everyone.includes(n.me) || b.createdBy === n.me;
  const bring = async () => { if (await again.run({ id: b.id })) { haptic.success(); toast('Bill restored', { icon: 'check-circle' }); } else haptic.error(); };
  const undo = () => void restoreBill({ id: b.id }).then(() => toast('Bill restored', { icon: 'check-circle' }), e => toast(explain(e), { icon: 'alert-circle' }));
  const accept = async () => { if (await reply.run({ id: b.id, reply: 'accept', version: b.version })) { haptic.success(); toast('Accepted', { icon: 'check-circle' }); } else haptic.error(); };
  // Go to the box for writing, which may be further down.
  // Kept here, so a half written comment is still there after looking at another tab.
  const [note, setNote] = useState('');
  const talk = () => { setTab('talk'); setTimeout(() => document.querySelector<HTMLElement>('main:not([inert]) textarea')?.focus(), 60); };
  const start = (kind: 'dispute' | 'question') => { reply.clear(); setMenu(false); setAsk(kind); };
  return (
    <>
      <Bar title="Bill" right={(can.edit || can.delete || can.reply) && <IconBtn n="more" label="More" onClick={() => setMenu(true)} />} />
      <div className="pad stack s6" style={{ paddingBottom: 32 }}>
        <Hero b={b}>{can.edit && <Btn kind="bw" size="md" icon="edit" wide onClick={() => go(`/bill/${b.id}/edit`)}>Edit bill</Btn>}</Hero>
        <div className="row s2 wrap"><BillChip state={gone ? 'deleted' : open.some(x => x.kind === 'dispute') ? 'question' : 'active'} />{open.some(x => x.kind === 'question') && <StatusChip reply="question" />}{b.upiRef && <Chip tone="neu" icon="receipt">From a receipt</Chip>}</div>
        {gone && <div className="stack s2"><Banner tone="info" icon="trash" title="This bill was deleted" action={can.delete && <Btn kind="" size="sm" busy={again.busy} onClick={() => void bring()}>Restore</Btn>}>It no longer counts in any balance. Payments already made stay.</Banner><Problem error={again.error} /></div>}
        {wanted && (
          <Rise i={1} className="card stack">
            <div><h2 className="t4">{b.replies[n.me] === 'review' ? 'Please check this bill again' : 'Is this right?'}</h2><p className="mu num">{lastMove(d.history, n.me) ?? `Your share is ${rupees(b.shares[n.me] ?? 0)}.`}</p></div>
            {!ask && <Problem error={reply.error} />}
            <Btn wide icon="check" busy={reply.busy && !ask} onClick={() => void accept()}>Accept</Btn>
            <div className="pair"><Btn kind="b3" size="md" onClick={() => start('question')}>Ask a question</Btn><Btn kind="b3" size="md" onClick={() => start('dispute')}>Dispute</Btn></div>
          </Rise>
        )}
        {open.map(x => <Open key={x.id} d={d} item={x} keeper={keeper} onTalk={talk} />)}
        <div className="stack s4">
          <Tabs id="bill" label="Parts of this bill" value={tab} onChange={setTab} options={[['people', 'People'], ['talk', d.comments.length ? `Comments (${d.comments.length})` : 'Comments'], ['history', 'History']]} />
          <m.div key={tab} {...panelOf('bill', tab)} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}>
            {tab === 'people' && (
              <div className="stack s6">
                <People b={b} answers={!gone} />
                {can.seeReceipt && b.receiptId && <Receipt id={b.receiptId} />}
                {(b.note || b.payee || b.upiRef) && <Facts rows={[...(b.note ? [['Note', b.note] as [string, string]] : []), ...(b.payee ? [['Paid to', b.payee] as [string, string]] : []), ...(b.upiRef ? [['UPI reference', b.upiRef] as [string, string]] : [])]} />}
                {guests.length > 0 && (
                  <section className="stack s2"><Head>Friends without Split</Head><p className="mu">Send a link so they can see this bill and answer. No account needed.</p>
                    <div className="lst">{guests.map(p => <GuestLine key={p} d={d} person={p} can={mayLink && online} />)}</div></section>
                )}
              </div>
            )}
            {tab === 'talk' && <Talk d={d} text={note} setText={setNote} />}
            {tab === 'history' && <Steps list={d.history.map(h => sentence(h, n))} />}
          </m.div>
        </div>
      </div>
      <Sheet open={menu} title={b.title} onClose={() => setMenu(false)}>
        {can.edit && <ActionRow icon="edit" label="Edit bill" onClick={() => go(`/bill/${b.id}/edit`)} />}
        {can.reply && !mine && <ActionRow icon="help" label="Ask a question" note="Balances stay the same" onClick={() => start('question')} />}
        {can.reply && mine?.kind !== 'dispute' && <ActionRow icon="alert-circle" label="Dispute" note="Your share is set aside until this is sorted out" onClick={() => start('dispute')} />}
        {can.delete && (gone ? <ActionRow icon="undo" label="Restore bill" onClick={() => { setMenu(false); void bring(); }} /> : <ActionRow icon="trash" label="Delete bill" danger onClick={() => { setMenu(false); setSure(true); }} />)}
      </Sheet>
      <Dialog open={sure} title="Delete this bill?" text={`It stops counting for ${everyone.length} people. It stays in the history, and payments already made are kept.`} yes="Delete" no="Keep it" danger onClose={() => setSure(false)}
        onYes={async () => { await remove.loud({ id: b.id }); haptic.warn(); toast('Bill deleted', { icon: 'trash', action: 'Undo', onAction: undo }); }} />
      <Words open={!!ask} title={ask === 'dispute' ? 'Dispute this bill' : 'Ask a question'} label={ask === 'dispute' ? 'What is wrong?' : 'Your question'} hint={ask === 'dispute' ? 'Your share is set aside until this is sorted out.' : 'Balances stay the same.'} yes={ask === 'dispute' ? 'Send dispute' : 'Send question'} busy={reply.busy} error={reply.error} onClose={() => setAsk(null)}
        onSend={async text => { if (!(await reply.run({ id: b.id, reply: ask!, text, version: b.version }))) return false; toast(ask === 'dispute' ? 'Dispute sent' : 'Question sent', { icon: 'message' }); return true; }} />
    </>
  );
}

/** "Your share changed from ₹500 to ₹600", from the newest edit that moved it. */
function lastMove(list: HistoryItem[], me: string): string | null {
  const h = list.findLast(x => x.what === 'edited' && x.before?.shares && x.after?.shares && x.before.shares[me] !== x.after.shares[me]);
  const [a, b] = [h?.before?.shares?.[me], h?.after?.shares?.[me]];
  if (b === undefined) return null;
  return `${a === undefined ? `Your share is ${rupees(b)}` : `Your share changed from ${rupees(a)} to ${rupees(b)}`}.${h!.reason ? ` Reason: ${h!.reason}` : ''}`;
}

function sentence(h: HistoryItem, n: Names): Step {
  const who = n.name(h.by);
  const their = h.by === n.me ? 'your' : 'their';
  const text = {
    created: `${who} added this bill${h.after?.total ? ` of ${rupees(h.after.total)}` : ''}`, edited: `${who} changed this bill`, deleted: `${who} deleted this bill`, restored: `${who} brought this bill back`,
    accepted: `${who} accepted`, disputed: `${who} disputed ${their} share`, asked: `${who} asked a question`, resolved: `${who} marked it as sorted out`,
  }[h.what] ?? `${who} changed something`;
  return { id: h.id, text, reason: h.reason, at: h.at, changes: h.what === 'edited' ? changesOf(h.before, h.after, n) : undefined };
}

function Receipt({ id }: { id: string }) {
  const r = useReceipt(id);
  return <ReceiptRow url={r.url} missing={r.error ? (r.error.code === 'offline' ? 'Connect to the internet to see it' : 'It could not be opened') : undefined} />;
}

function GuestLine({ d, person, can }: { d: BillDetail; person: string; can: boolean }) {
  const make = useSave(makeBillLink);
  return <GuestLink id={person} can={can} link={d.links.find(l => l.personId === person)} make={async () => {
    const out = await make.run({ billId: d.bill.id, personId: person });
    return out && { url: out.url, text: `Here is the bill for “${d.bill.title}”. You can check your share and answer without an account:` };
  }} error={make.error} />;
}

/* ---------- questions and disputes ---------- */

function Open({ d, item, keeper, onTalk }: { d: BillDetail; item: Bill['disputes'][number]; keeper: boolean; onTalk: () => void }) {
  const n = useNames();
  const { bill: b } = d;
  const [ask, setAsk] = useState(false);
  const close = useSave(resolve);
  const mine = item.by === n.me;
  const dispute = item.kind === 'dispute';
  const said = d.comments.find(c => c.disputeId === item.id && c.by === item.by)?.text;
  const answered = d.comments.some(c => c.by === n.me && c.at > item.at) || d.history.some(h => h.what === 'edited' && h.at > item.at);
  const finish = async (text?: string) => {
    if (!(await close.run({ billId: b.id, disputeId: item.id, text }))) { haptic.error(); return false; }
    haptic.success();
    toast(dispute ? 'Sorted out. The share counts again' : 'Question closed', { icon: 'check-circle' });
    return true;
  };
  return (
    <Rise i={1} className="card stack">
      <Banner tone="disp" icon={dispute ? 'alert-circle' : 'help'} title={mine ? (dispute ? 'Your share is set aside until this is sorted out' : 'You asked a question') : dispute ? `${n.name(item.by)} disputed their share` : `${n.name(item.by)} asked a question`}>
        {said && <span style={{ overflowWrap: 'anywhere' }}>“{said}”</span>}
      </Banner>
      {!mine && dispute && <p className="mu num">{rupees(b.shares[item.by] ?? 0)} is set aside until this is sorted out.</p>}
      {!ask && <Problem error={close.error} />}
      {mine ? <div className="pair"><Btn kind="b3" size="md" onClick={onTalk}>Comments</Btn><Btn kind="b3" size="md" busy={close.busy} onClick={() => void finish()}>{dispute ? 'It is sorted out' : 'Close question'}</Btn></div>
        : keeper && <div className="stack s2"><div className="pair"><Btn kind="b3" size="md" onClick={() => go(`/bill/${b.id}/edit`)}>Fix the bill</Btn><Btn kind="b3" size="md" onClick={onTalk}>Reply</Btn></div><Btn kind="" size="md" busy={close.busy && !ask} onClick={() => (answered ? void finish() : (close.clear(), setAsk(true)))}>{dispute ? 'Mark as sorted out' : 'Mark as answered'}</Btn></div>}
      <Words open={ask} title={dispute ? 'Mark as sorted out' : 'Mark as answered'} label={dispute ? 'What did you agree?' : 'Your answer'} hint={dispute ? `The share counts again. ${n.first(item.by)} is asked to check the bill once more.` : `${n.first(item.by)} can read it on the bill.`} yes="Send and close" busy={close.busy} error={close.error} onClose={() => setAsk(false)} onSend={finish} />
    </Rise>
  );
}

/** A short text that must be sent with an action. It stays when sending fails. */
function Words({ open, title, label, hint, yes, busy, error, onClose, onSend }: { open: boolean; title: string; label: string; hint: string; yes: string; busy: boolean; error?: { message: string }; onClose: () => void; onSend: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const send = async () => {
    setTried(true);
    if (!text.trim()) return haptic.error();
    if (await onSend(text.trim())) { setText(''); setTried(false); onClose(); } else haptic.error();
  };
  return (
    <Sheet open={open} title={title} onClose={onClose}>
      <form className="stack s4" onSubmit={e => { e.preventDefault(); void send(); }}>
        <TextArea label={label} value={text} maxLength={500} onChange={setText} help={hint} error={tried && !text.trim() ? 'Write something first' : undefined} />
        <Problem error={error} />
        <Btn wide type="submit" busy={busy}>{yes}</Btn>
      </form>
    </Sheet>
  );
}

function Talk({ d, text, setText }: { d: BillDetail; text: string; setText: (t: string) => void }) {
  const n = useNames();
  const say = useSave(comment);
  const send = async () => { if (text.trim() && (await say.run({ billId: d.bill.id, text: text.trim() }))) setText(''); };
  return (
    <div className="stack s4">
      {d.comments.length ? <ul className="stack s2">{d.comments.map(c => <li key={c.id} className={`bub ${c.by === n.me ? 'me' : ''}`} style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-line' }}>{c.text}<small>{n.name(c.by)} · {stamp(c.at)}</small></li>)}</ul>
        : <Empty icon="message" title="No comments yet" text="Questions and answers about this bill show here." />}
      <form className="stack s2" onSubmit={e => { e.preventDefault(); void send(); }}>
        <TextArea label="Write a comment" value={text} onChange={v => { setText(v); say.clear(); }} help="Everyone who can see this bill can read it." />
        <Problem error={say.error} />
        <Btn kind="b3" size="md" type="submit" wide disabled={!text.trim()} busy={say.busy}>Send</Btn>
      </form>
    </div>
  );
}

/* ---------- a bill that waits on this phone ---------- */

function Unsent({ item }: { item: OutboxItem }) {
  const b = asBill(item);
  const { retry, remove } = useOutbox();
  const { online, keeps } = useSync();
  const image = useBlobUrl(item.image?.blob);
  const [sure, setSure] = useState(false);
  const no = item.state === 'refused';
  return (
    <>
      <Bar title="Bill" />
      <div className="pad stack s6" style={{ paddingBottom: 32 }}>
        <Hero b={b} />
        {no ? (
          <div className="card stack">
            <Banner tone="owe" icon="alert-triangle" title="This bill was not saved">{item.error?.message}</Banner>
            <Btn wide icon="edit" onClick={() => go(`/bill/${item.id}/edit`)}>Fix the bill</Btn>
            {item.image && item.error?.field === 'receipt' && <Btn kind="b3" size="md" wide onClick={() => void retry(item.id, { withoutImage: true })}>Save without the image</Btn>}
            <Btn kind="b3" size="md" wide onClick={() => void retry(item.id)}>Try again</Btn>
          </div>
        ) : <Banner tone="pend" icon="clock" title={online ? 'Being sent' : 'Waiting to be sent'}>{online ? 'This takes a moment.' : keeps ? 'It is saved on this phone and sent when you are online. It does not count in balances yet.' : 'Keep this tab open until you are online again, or the bill is lost.'}</Banner>}
        <People b={b} />
        {image && <ReceiptRow url={image} />}
        {b.note && <Facts rows={[['Note', b.note]]} />}
        {item.state !== 'sending' && <Btn kind="b4" size="md" wide icon="trash" onClick={() => setSure(true)}>Remove this bill</Btn>}
      </div>
      <Dialog open={sure} title="Remove this bill?" text="It was not sent to anyone. It is removed from this phone for good." yes="Remove" no="Keep it" danger onClose={() => setSure(false)} onYes={async () => { await remove(item.id); toast('Removed'); back('/'); }} />
    </>
  );
}
