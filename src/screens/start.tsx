import { AnimatePresence } from 'motion/react';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Me } from '../../shared/api';
import { addPerson, openInvite, updateMe, type InviteInfo } from '../data/actions';
import { useConfig, usePeople, useSave, useSession, useSnapshot, useSync } from '../data/hooks';
import type { IllName } from '../design/illustrations';
import { useContacts } from '../device/contacts';
import { prepareGoogle, resetPassword, signInAgain, signInWithEmail, signInWithGoogle, testSignIn, type LeaveOptions } from '../device/google';
import { back, go, invitedBy, savePlace, useRoute } from '../nav';
import { Avatar, Banner, Btn, count, Dialog, EASE, Empty, explain, haptic, IconBtn, Illo, m, PhotoPicker, Problem, Skeleton, Steps, TextField, upiProblem } from '../ui/kit';

const UpiQr = lazy(() => import('../ui/UpiQr'));

const SLIDES: [IllName, string, string][] = [
  ['bill', 'Add a bill, split it your way', 'Type it, or share a UPI receipt. Every paisa adds up.'],
  ['settle', 'Settle up clearly', 'See who owes whom, pay in any UPI app and record it here.'],
];

/** Everything before the app itself. The address says which part, so the phone's back button works: #/start/tour/1 */
export default function Start() {
  const { state, message } = useSession();
  const { parts } = useRoute();
  // Under the privacy note, stay on the part that was open.
  const last = useRef(parts);
  if (parts[0] !== 'privacy') last.current = parts;
  const [, part, step] = last.current[0] === 'start' ? last.current : [];
  // Load Google's part early, so its window opens straight after the tap.
  useEffect(() => { void prepareGoogle().catch(() => {}); }, []);
  const at = state === 'setup' ? part === 'upi' ? 'Get paid with UPI' : part === 'friends' ? 'Add friends' : 'Your name' : state === 'waiting' ? 'Waiting for approval' : state === 'closed' ? 'Not open yet' : part === 'tour' ? 'What Split does' : part === 'sign' ? 'Sign in' : 'Welcome';
  const reading = parts[0] === 'privacy';
  const shown = useRef('');
  // A new part is a new page: it has its own title, and screen readers and keyboards start at its top.
  useEffect(() => {
    if (reading) return;
    document.title = `${at} · Split`;
    const main = document.querySelector<HTMLElement>('main:not([inert])');
    if (shown.current && main) { main.tabIndex = -1; main.focus({ preventScroll: true }); }
    shown.current = at;
  }, [at, reading]);
  if (state === 'setup') return <Setup at={part === 'upi' ? 1 : part === 'friends' ? 2 : 0} />;
  if (state === 'waiting' || state === 'closed') return <NotYet closed={state === 'closed'} message={message} />;
  if (part === 'tour') return <Tour at={Math.min(Math.max(Number(step) || 0, 0), SLIDES.length - 1)} />;
  if (part === 'sign') return <SignIn />;
  return <Cover message={message} />;
}

const Logo = () => <div className="row s2 pad" style={{ height: 56, flex: 'none' }}><span className="mark tiny edge" aria-hidden="true">s</span><b className="t4">split</b></div>;

/** Who invited you, when you came from an invite link. */
function Invited() {
  const code = invitedBy();
  const [info, setInfo] = useState<InviteInfo | 'old'>();
  useEffect(() => {
    let live = true;
    if (code) openInvite(code).then(i => live && setInfo(i), e => live && ['gone', 'not-found'].includes((e as { code?: string }).code ?? '') && setInfo('old'));
    return () => { live = false; };
  }, [code]);
  if (!info) return null;
  if (info === 'old') return <Banner tone="info" icon="link" title="This invite no longer works">You can still sign in, and ask your friend for a new link.</Banner>;
  return <Banner tone="paid" icon="user-plus" title={`${info.fromName} invited you`}>{info.groupName ? `Sign in to join ${info.groupName}.` : 'Sign in to share bills together.'}</Banner>;
}

function Cover({ message }: { message?: string }) {
  const { online } = useSync();
  return (
    <main className="page flow">
      <Logo />
      <div className="pad stack s6" style={{ margin: 'auto 0' }}>
        <Illo n="people" float />
        <div className="ctr stack s2"><h1 className="t1 xl">Split bills, not friendships</h1><p className="lede">Shared costs with friends, flatmates and trips, always fair and clear.</p></div>
        <Invited />
        {online ? message && <Banner tone="info" icon="info" title={message} /> : <Banner tone="info" icon="wifi-off" title="Connect to sign in" action={<button type="button" className="lk" onClick={() => location.reload()}>Try again</button>}>Split needs the internet the first time.</Banner>}
      </div>
      <div className="foot"><Btn wide onClick={() => go('/start/tour')}>Get started</Btn><Btn kind="" wide onClick={() => go('/start/sign')}>I already have an account</Btn></div>
    </main>
  );
}

function Tour({ at }: { at: number }) {
  const [seen, setSeen] = useState({ at, dir: 1 });
  if (seen.at !== at) setSeen({ at, dir: at > seen.at ? 1 : -1 });
  const next = () => { haptic.pick(); go(at === SLIDES.length - 1 ? '/start/sign' : `/start/tour/${at + 1}`); };
  const [art, title, text] = SLIDES[at];
  return (
    <main className="page flow">
      <div className="bar"><IconBtn n="chevron-left" label="Back" onClick={() => back()} /><button type="button" className="lk" style={{ paddingInline: 10 }} onClick={() => go('/start/sign')}>Skip</button></div>
      <div style={{ flex: 1, display: 'grid', alignItems: 'center', overflow: 'hidden', minHeight: 'max-content' }} aria-live="polite">
        <AnimatePresence mode="popLayout" initial={false} custom={seen.dir}>
          <m.div key={at} custom={seen.dir} className="pad stack s6" variants={{ in: (d: number) => ({ x: d * 90, opacity: 0 }), on: { x: 0, opacity: 1 }, out: (d: number) => ({ x: d * -90, opacity: 0 }) }} initial="in" animate="on" exit="out" transition={{ duration: 0.32, ease: EASE }}
            style={{ touchAction: 'pan-y' }} drag="x" dragConstraints={{ left: 0, right: 0 }} dragElastic={0.35} onDragEnd={(_, i) => { if (i.offset.x < -60) next(); else if (i.offset.x > 60) back(); }}>
            <Illo n={art} float /><div className="ctr stack s2"><h1 className="t1">{title}</h1><p className="lede">{text}</p></div>
          </m.div>
        </AnimatePresence>
      </div>
      <div className="foot" style={{ gap: 20 }}><div className="dots" role="img" aria-label={`Slide ${at + 1} of ${SLIDES.length}`}>{SLIDES.map((_, i) => <i key={i} className={i === at ? 'on' : ''} />)}</div><Btn wide onClick={next}>{at === SLIDES.length - 1 ? 'Continue' : 'Next'}</Btn></div>
    </main>
  );
}

/* ---------- signing in ---------- */

/** Google's own logo colours, as its rules ask. */
const G = () => <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" /><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" /><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" /><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" /></svg>;

type Way = (o?: LeaveOptions) => Promise<void>;
/** One sign-in at a time, with its error, and a question first when it would delete someone's unsent bills. */
function useEnter() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [ask, setAsk] = useState<{ text: string; way: Way }>();
  const run = async (way: Way, o?: LeaveOptions) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try { await way(o); haptic.success(); } catch (e) {
      const { field, message } = e as { field?: string; message: string };
      if (field === 'unsent') setAsk({ text: message, way });
      else { haptic.error(); setError(explain(e)); }
    }
    setBusy(false);
  };
  const dialog = <Dialog open={!!ask} title="Delete unsent bills?" text={ask?.text ?? ''} yes="Delete" no="Go back" danger onClose={() => setAsk(undefined)} onYes={() => { if (ask) void run(ask.way, { dropUnsent: true }); }} />;
  return { busy, error, run, dialog };
}

function GoogleBtn({ busy, onClick, children }: { busy: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="btn bgo blk" aria-disabled={busy} onClick={() => { haptic.tap(); onClick(); }}>{busy ? <i className="spin" style={{ position: 'static', margin: 0 }} aria-hidden="true" /> : <G />}<span>{busy ? 'Waiting for Google' : children}</span></button>;
}

/** Email and password, or Google, with every way it can go wrong. */
function Ways() {
  const config = useConfig();
  const { online } = useSync();
  const enter = useEnter();
  const code = invitedBy();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [seen, setSeen] = useState(false);
  const [tried, setTried] = useState<'' | 'go' | 'reset'>('');
  const [by, setBy] = useState<'email' | 'google' | 'reset'>('email');
  const [mail, setMail] = useState<'confirm' | 'reset'>();
  const [connect, setConnect] = useState(false);
  // On this computer, before Firebase is set up, any password works. The server refuses this once online.
  const test = !!config?.testSignIn && !config.firebase;
  const to = email.trim();
  const badEmail = !/^\S+@\S+\.\S+$/.test(to);
  const withEmail = (quiet: boolean) => {
    setTried('go');
    if (badEmail || !password) return haptic.error();
    setBy('email');
    void enter.run(async o => {
      if (test) return testSignIn(to, '', code, o);
      if ((await signInWithEmail(to, password, code, { ...o, quiet })) === 'check-email') setMail('confirm');
    });
  };
  const forgot = () => {
    if (test) return setConnect(true);
    setTried('reset');
    if (badEmail) return haptic.error();
    setBy('reset');
    void enter.run(async () => { await resetPassword(to); setMail('reset'); });
  };
  if (!config) return online ? <Skeleton kind="card" /> : <Banner tone="info" icon="wifi-off" title="Connect to sign in">Split needs the internet for this.</Banner>;
  if (!config.firebase && !test) return <Banner tone="pend" icon="clock" title="Sign-in is not set up yet">The person who runs Split still has to finish this.</Banner>;
  return (
    <>
      {!online && <Banner tone="info" icon="wifi-off" title="Connect to sign in">Split needs the internet for this.</Banner>}
      {mail && <Banner tone="info" icon="mail" title="Check your email" action={mail === 'confirm' && <button type="button" className="lk" onClick={() => withEmail(false)}>Send again</button>}>{mail === 'confirm' ? `Open the link we sent to ${to}, then press Continue here. Look in spam too.` : `If ${to} has an account, a link for a new password is there.`}</Banner>}
      {connect && <Banner tone="info" icon="link" title="Google is not connected yet">On this computer, run npm run google and follow the steps. Until then, sign in with any email and password.</Banner>}
      <Problem error={enter.error} />
      <form className="stack" noValidate onSubmit={e => { e.preventDefault(); if (!enter.busy) withEmail(mail === 'confirm'); }}>
        <TextField label="Email" value={email} onChange={v => { setEmail(v); setMail(undefined); }} type="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="email" enterKeyHint="next" maxLength={200} error={tried && badEmail ? 'Enter your email' : undefined} />
        <TextField label="Password" value={password} onChange={setPassword} type={seen ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="current-password" enterKeyHint="go" maxLength={200} error={tried === 'go' && !password ? 'Enter your password' : undefined}
          help={test ? 'Test on this computer: any password works' : undefined} after={<IconBtn n={seen ? 'eye-off' : 'eye'} label={seen ? 'Hide password' : 'Show password'} kind="g" onClick={() => setSeen(!seen)} />} />
        <button type="button" className="lk" style={{ justifySelf: 'end', marginBlock: -8 }} onClick={() => { if (!enter.busy) forgot(); }}>Forgot password?</button>
        <Btn type="submit" wide busy={enter.busy && by !== 'google'}>Continue</Btn>
      </form>
      <p className="or">or</p>
      <GoogleBtn busy={enter.busy && by === 'google'} onClick={() => { if (test) return setConnect(true); setBy('google'); void enter.run(o => signInWithGoogle(code, o)); }}>Continue with Google</GoogleBtn>
      {enter.dialog}
    </>
  );
}

function SignIn() {
  return (
    <main className="page flow">
      <div className="bar"><IconBtn n="chevron-left" label="Back" onClick={() => back()} /></div>
      <div className="pad stack s6" style={{ margin: 'auto 0' }}>
        <div className="ctr stack s2"><h1 className="t1">Log in to Split</h1><p className="lede">New here? Continue makes your account.</p></div>
        <Invited />
        <Ways />
      </div>
      <div className="foot" style={{ justifyItems: 'center' }}><button type="button" className="lk" onClick={() => go('/privacy')}>Privacy note</button></div>
    </main>
  );
}

/** We know who they are, but Split does not let them in yet. */
function NotYet({ closed, message }: { closed: boolean; message?: string }) {
  return (
    <main className="page flow">
      <Logo />
      <div className="pad stack s6" style={{ margin: 'auto 0' }}>
        <Illo n={closed ? 'secure' : 'people'} />
        <div className="ctr stack s2">
          <h1 className="t1">{closed ? 'Not open yet' : 'Waiting for approval'}</h1>
          <p className="lede">{message ?? (closed ? 'New people cannot join right now.' : 'The person who runs Split has to let you in.')}</p>
        </div>
      </div>
      <div className="foot"><Btn wide onClick={() => { signInAgain(); go('/start/sign', { replace: true }); }}>Sign in again</Btn></div>
    </main>
  );
}

/* ---------- three steps ---------- */

function Setup({ at }: { at: number }) {
  const me = useSnapshot()?.me;
  if (!me) return <main className="page"><div className="pad" style={{ paddingTop: 72 }}><Skeleton kind="page" /></div></main>;
  return <SetupForm at={at} me={me} />;
}
const PATHS = ['/start/name', '/start/upi', '/start/friends'];
function SetupForm({ at, me }: { at: number; me: Me }) {
  const [name, setName] = useState(me.name);
  const [photo, setPhoto] = useState(me.photo);
  const [color, setColor] = useState(me.color);
  const [upi, setUpi] = useState(me.upi ?? '');
  const [tried, setTried] = useState(false);
  const [good, setGood] = useState('');
  const save = useSave(updateMe);
  const badUpi = upiProblem(upi);
  // The QR code follows a moment after typing stops.
  useEffect(() => { const t = setTimeout(() => setGood(upiProblem(upi) ? '' : upi.trim()), 350); return () => clearTimeout(t); }, [upi]);
  const next = async (skip = false) => {
    setTried(true);
    if ((at === 0 && !name.trim()) || (at === 1 && !skip && badUpi)) return haptic.error();
    const done = await save.run(at === 0 ? { name: name.trim(), color, /* The saved photo is an address. Only a new picture is sent. */ ...(photo !== me.photo && { photo: photo ?? null }) } : at === 1 ? { upi: (skip ? me.upi : upi.trim()) || null } : { setupDone: true });
    if (!done) return haptic.error();
    setTried(false);
    if (at < 2) go(PATHS[at + 1]);
    else haptic.success();
  };
  return (
    <main className="page flow">
      <div className="bar" style={{ gap: 12, paddingRight: 20 }}>{at > 0 ? <IconBtn n="chevron-left" label="Back" onClick={() => back(PATHS[at - 1])} /> : <span style={{ width: 0 }} />}<div className="grow"><Steps at={at + 1} of={3} /></div></div>
      <form style={{ display: 'contents' }} noValidate onSubmit={e => { e.preventDefault(); void next(); }}>
        <m.div key={at} className="pad stack s6" style={{ paddingTop: 12 }} initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ duration: 0.28, ease: EASE }}>
          {at === 0 && <>
            <div className="stack s2"><h1 className="t1">What should we call you?</h1><p className="lede">This is how you appear on bills you share.</p></div>
            <PhotoPicker photo={photo} color={color} name={name} onPhoto={setPhoto} onColor={setColor} />
            <TextField label="Your name" value={name} onChange={setName} maxLength={40} autoComplete="name" enterKeyHint="next" error={tried && !name.trim() ? 'Enter your name' : undefined} />
          </>}
          {at === 1 && <>
            <div className="stack s2"><h1 className="t1">Get paid with UPI</h1><p className="lede">Used only so friends can pay you. Split never sends or takes money.</p></div>
            <TextField label="Your UPI ID (optional)" value={upi} onChange={setUpi} maxLength={150} inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" enterKeyHint="next" placeholder="name@bank" error={tried ? badUpi : undefined} help="Check it yourself. No bank verifies it" />
            {good && <div className="stack s2" style={{ justifyItems: 'center' }}><Suspense fallback={<div style={{ height: 168 }} />}><UpiQr upi={good} name={name} size={168} /></Suspense><p className="mu ctr">Your QR code. A wrong letter would pay someone else.</p></div>}
          </>}
          {at === 2 && <Friends busy={save.busy} onContacts={() => { savePlace('/contacts'); void next(); }} />}
        </m.div>
        <div className="foot stick">
          <Problem error={save.error} />
          <Btn type="submit" wide busy={save.busy}>{at === 2 ? 'Start using Split' : 'Continue'}</Btn>
          {at === 1 && <Btn kind="" wide disabled={save.busy} onClick={() => void next(true)}>Skip for now</Btn>}
        </div>
      </form>
    </main>
  );
}

function Friends({ busy, onContacts }: { busy: boolean; onContacts: () => void }) {
  const people = usePeople();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const add = useSave(addPerson);
  const book = useContacts();
  const invited = !!invitedBy();
  const submit = async () => {
    setTried(true);
    if (!name.trim()) return haptic.error();
    if (await add.run({ name: name.trim() })) { haptic.success(); setName(''); setTried(false); }
  };
  return (
    <>
      <div className="stack s2"><h1 className="t1">Who do you split with?</h1><p className="lede">Add a few people now, or later with your first bill.</p></div>
      {people.length ? <ul className="lst">{people.map(p => <li key={p.id} className="li"><Avatar who={p} /><span className="tx"><b className="cut">{p.name}</b><small>{p.kind === 'user' ? 'On Split' : 'Added by name'}</small></span></li>)}</ul> : !open && <Empty art="people" title="Nobody here yet" text="Friends do not need the app to be on a bill." />}
      {open && (
        <div className="stack s2">
          <TextField label="Friend's name" value={name} onChange={setName} maxLength={40} autoComplete="off" autoFocus enterKeyHint="done" error={tried && !name.trim() ? 'Enter a name' : undefined} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } }} />
          <Problem error={add.error} />
          <Btn kind="b3" icon="plus" size="md" wide busy={add.busy} onClick={() => void submit()}>Add this friend</Btn>
        </div>
      )}
      <div className="stack s2">
        {!open && <Btn kind="b3" icon="user-plus" wide disabled={busy} onClick={() => setOpen(true)}>Add by hand</Btn>}
        {!invited && <Btn kind="b2" icon="users" wide disabled={busy} onClick={onContacts}>{book ? 'Find friends in your contacts' : 'Find in Google contacts'}</Btn>}
        <p className="mu ctr">{book ? `${count(book.list.length, 'contact')} loaded. They stay on this phone.` : invited ? 'You can find friends in your Google contacts later.' : 'Contacts stay on this phone.'}</p>
      </div>
    </>
  );
}
