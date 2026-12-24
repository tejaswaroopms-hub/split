import { useEffect, useRef, useState } from 'react';
import { fullDate, isoDate, MAX_PAISE, rupees, today } from '../../shared/money/format';
import { readFacts, type ReceiptFacts } from '../../shared/receipt/parse';
import { logEvent } from '../data/actions';
import { setDraft } from '../data/draft';
import { useBlobUrl } from '../data/hooks';
import { isApple } from '../device/install';
import { readReceipt, shrink, warmUp } from '../device/readReceipt';
import { clearShared, readShared } from '../device/shared';
import { back, currentRoute, go } from '../nav';
import { Banner, Bar, Btn, Chip, DateSheet, FilterChip, haptic, Head, Icon, Illo, m, MoneyInput, PickImage, Problem, Radios, Rise, TextField, Viewer } from '../ui/kit';

/** From a payment receipt to a bill or a repayment. Everything can be corrected, and nothing is saved here. */
type Stage = { at: 'pick'; error?: string } | { at: 'reading'; image: Blob } | { at: 'check'; image?: Blob; facts: ReceiptFacts; failed?: boolean; words?: string; more?: number };
const NOTHING: ReceiptFacts = { amount: null, sure: false, others: [], date: null, payee: null, ref: null, unfinished: false, link: null };

export default function Receipt() {
  const [stage, setStage] = useState<Stage>({ at: 'pick' });
  const run = useRef(0);

  const read = async (file: Blob, words = '', more = 0) => {
    const mine = ++run.current;
    const show = (s: Stage) => { if (mine === run.current) setStage(s); };
    let image: Blob;
    try {
      image = await shrink(file);
    } catch {
      haptic.error();
      return show({ at: 'pick', error: 'That file could not be opened as an image. Try a screenshot of the receipt' });
    }
    show({ at: 'reading', image });
    try {
      const facts = await readReceipt(file, words);
      if (mine === run.current) haptic.success();
      show({ at: 'check', image, facts, more });
    } catch {
      logEvent('receipt-read-failed');
      // Words that came with the image may still help.
      show({ at: 'check', image, facts: words ? readFacts(words) : NOTHING, failed: true, more });
    }
  };

  useEffect(() => {
    warmUp();
    if (!currentRoute().query.has('shared')) return;
    const mine = run.current;
    void readShared().then(s => {
      if (mine !== run.current) return;
      if (s?.image) void read(s.image, s.text, s.images - 1);
      else if (s?.text.trim()) setStage({ at: 'check', facts: readFacts(s.text), words: s.text.trim() });
      else setStage({ at: 'pick', error: s?.others ? 'Split can read images only. Take a screenshot of the receipt and share that' : 'The shared image did not arrive. Choose it here instead' });
    });
    return () => { run.current++; };
  }, []);

  const pick = (f: File) => { void clearShared(); void read(f); };
  const leave = () => { run.current++; void clearShared(); back(); };

  return (
    <>
      <Bar closeIcon title={stage.at === 'check' ? 'Check the details' : 'Read a receipt'} onBack={leave} />
      {stage.at === 'pick' && (
        <>
          <div className="pad stack s6" style={{ margin: 'auto 0', paddingBlock: 24 }}>
            <Illo n="bill" float />
            <div className="ctr stack s2"><h2 className="t1">Start from a receipt</h2><p className="lede">Choose a screenshot of a UPI payment. Split finds the amount, date and name. You check them.</p></div>
            {stage.error && <Problem error={stage.error} />}
          </div>
          <div className="foot">
            <PickImage className="btn b1 blk" onFile={pick}><Icon n="image" /><span>Choose a screenshot</span></PickImage>
            <PickImage className="btn b3 blk" camera onFile={pick}><Icon n="camera" /><span>Take a photo</span></PickImage>
            <p className="mu ctr">{isApple()
              ? 'iPhones cannot share a receipt straight into Split. Take a screenshot in your UPI app, then choose it here.'
              : 'Tip: in your UPI app, tap Share and choose Split.'} The receipt is read on this phone.</p>
          </div>
        </>
      )}
      {stage.at === 'reading' && <Reading image={stage.image} onSkip={() => { run.current++; setStage({ at: 'check', image: stage.image, facts: NOTHING }); }} />}
      {stage.at === 'check' && <Check key={run.current} {...stage} onAgain={pick} onLeave={leave} />}
    </>
  );
}

function Reading({ image, onSkip }: { image: Blob; onSkip: () => void }) {
  const url = useBlobUrl(image);
  return (
    <div className="pad stack s6" style={{ margin: 'auto 0', paddingBlock: 24 }}>
      <div className="scan">
        {url ? <img src={url} alt="Your receipt" /> : <div style={{ height: 300 }} />}
        <m.div className="sweep" animate={{ y: ['4%', '96%', '4%'] }} transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut' }}><div className="line" /></m.div>
      </div>
      <div className="ctr stack s2" role="status"><h2 className="t3">Reading your receipt</h2><p className="mu">The first one takes a little longer.</p></div>
      <Btn kind="" onClick={onSkip}>Type it instead</Btn>
    </div>
  );
}

function Check({ image, facts, failed, words, more, onAgain, onLeave }: { image?: Blob; facts: ReceiptFacts; failed?: boolean; words?: string; more?: number; onAgain: (f: File) => void; onLeave: () => void }) {
  const url = useBlobUrl(image);
  const q = currentRoute().query;
  const received = facts.payee?.direction === 'received';
  const [amount, setAmount] = useState(Math.min(facts.amount ?? 0, MAX_PAISE));
  const [date, setDate] = useState(facts.date ?? today());
  const [name, setName] = useState(facts.payee?.name ?? '');
  const [ref, setRef] = useState(facts.ref ?? '');
  const [use, setUse] = useState<'bill' | 'repayment'>(received || q.get('use') === 'repayment' ? 'repayment' : 'bill');
  const [open, setOpen] = useState<'image' | 'date' | null>(null);
  const [tried, setTried] = useState(false);
  const badRef = ref && ref.length !== 12 ? 'A UPI reference has 12 digits. Leave it empty if you do not have it' : undefined;

  const next = async () => {
    setTried(true);
    if (!amount || badRef) return haptic.error();
    await setDraft({
      use, image, groupId: q.get('group') ?? undefined, personId: q.get('person') ?? undefined,
      facts: { amount, date, ref: ref || null, payee: name.trim() ? { name: name.trim(), direction: facts.payee?.direction ?? 'sent' } : null },
    });
    // Only whether the amount was right, never the amount. This tells us how well reading works.
    if (image && facts.amount) logEvent(facts.amount === amount ? 'receipt-correct' : 'receipt-corrected');
    void clearShared();
    go(use === 'bill' ? '/add?receipt=1' : '/settle?receipt=1', { replace: true });
  };

  return (
    <>
      <div className="pad stack s6" style={{ paddingBlock: '8px 24px' }}>
        {failed && <Banner tone="pend" icon="info" title="We could not read this one">Your image is kept. Type the details below.</Banner>}
        {facts.unfinished && <Banner tone="owe" icon="alert-triangle" title="This payment may not have gone through">The receipt does not say it was completed. Check your UPI app first.</Banner>}
        {!!more && more > 0 && <Banner tone="info" icon="info" title="Only the first image was read">Add the other {more === 1 ? 'one' : more} one at a time.</Banner>}
        {words && !image && <Banner tone="info" icon="message" title="Your UPI app shared words, not an image">To keep the image with the bill, share a screenshot.</Banner>}
        <Rise className="card stack">
          <div className="row" style={{ alignItems: 'flex-start', gap: 14 }}>
            {image && <button type="button" aria-label="Enlarge receipt" onClick={() => setOpen('image')} style={{ width: 92, flex: 'none' }}>{url && <img src={url} alt="" style={{ width: 92, height: 132, objectFit: 'cover', objectPosition: 'top', borderRadius: 14, border: '1px solid var(--border)', display: 'block' }} />}</button>}
            <div className="grow stack s2">
              <MoneyInput big label="Amount in rupees" value={amount} onChange={setAmount} wrong={tried && !amount} />
              {amount > 0 && amount === facts.amount && <span>{facts.sure ? <Chip tone="owed" icon="check-circle">Read twice, matches</Chip> : <Chip tone="pend" icon="eye">Check the amount</Chip>}</span>}
              {!amount && <Problem error={tried ? 'Enter the amount' : facts.amount === null && !failed ? 'No amount found. Type it here' : undefined} />}
            </div>
          </div>
          {facts.others.length > 0 && <div className="row s2 wrap" role="group" aria-label="Other amounts on the receipt"><span className="mu">Or is it</span>{[...new Set([...(facts.amount ? [facts.amount] : []), ...facts.others])].filter(o => o !== amount).map(o => <FilterChip key={o} on={false} onClick={() => setAmount(o)}>{rupees(o)}</FilterChip>)}</div>}
          <div>
            <span className="lb" id="rdate">Date</span>
            <button type="button" className="fld" aria-labelledby="rdate rdate-v" onClick={() => setOpen('date')}><span id="rdate-v">{fullDate(date)}</span><Icon n="calendar" /></button>
          </div>
          <TextField label={received ? 'Paid by' : 'Paid to'} value={name} onChange={setName} maxLength={60} autoComplete="off" />
          <TextField label="UPI reference (optional)" value={ref} onChange={v => setRef(v.replace(/\D/g, '').slice(0, 12))} inputMode="numeric" autoComplete="off" error={tried ? badRef : undefined} />
        </Rise>
        <div className="stack s2">
          <Head>What is this receipt?</Head>
          <Radios label="What is this receipt?" value={use} onChange={setUse} options={[
            { value: 'bill', label: 'A new bill', note: 'Split it with a group or a friend' },
            { value: 'repayment', label: 'A repayment', note: received ? 'A friend paid you back' : 'You paid a friend back' },
          ]} />
        </div>
        {image && <PickImage className="btn md" onFile={onAgain}><Icon n="image" /><span>Use another image</span></PickImage>}
      </div>
      <div className="foot stick">
        <Btn wide onClick={() => void next()}>Continue</Btn>
        <p className="mu ctr">Nothing is saved yet. <button type="button" className="lk" onClick={onLeave}>Throw away</button></p>
      </div>
      <Viewer url={url} open={open === 'image'} onClose={() => setOpen(null)} />
      <DateSheet open={open === 'date'} value={date} onPick={d => { setDate(d > isoDate(new Date()) ? today() : d); setOpen(null); }} onClose={() => setOpen(null)} />
    </>
  );
}
