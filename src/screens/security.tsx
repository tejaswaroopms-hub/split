import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Session } from '../../shared/api';
import { stamp } from '../../shared/money/format';
import { endSession } from '../data/actions';
import { useMe, useQuery } from '../data/hooks';
import { addBiometric, canLock, canUseBiometric, lockNow, removeBiometric, removePin, tryBiometric, useAppLock } from '../device/appLock';
import { signOut, unsentBills } from '../device/google';
import { Banner, Bar, Btn, Chip, count, Dialog, ErrorState, haptic, Icon, Illo, Problem, Sheet, Skeleton, Switch, toast } from '../ui/kit';
import { setLockOn } from '../ui/lock';
import { Line, Section, useSure } from './parts/profile-bits';
import { checkPin, NewPin, PinPad } from './parts/profile-pin';

export default function Security() {
  const me = useMe();
  const lock = useAppLock();
  const [sheet, setSheet] = useState<'' | 'new' | 'change' | 'off'>('');
  const [known, setKnown] = useState(false);
  const [bio, setBio] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  useEffect(() => { void canUseBiometric().then(setBio); }, []);
  const open = (s: typeof sheet) => { setKnown(false); setSheet(s); };
  const done = (words: string) => { setSheet(''); toast(words, { icon: 'lock' }); };
  const finger = async (on: boolean) => {
    if (bioBusy) return;
    setBioBusy(true);
    if (!on) await removeBiometric();
    else if (await addBiometric(me?.name ?? '')) haptic.success();
    else toast('Your phone did not set this up. Your PIN still works', { icon: 'alert-circle' });
    setBioBusy(false);
  };
  return (
    <>
      <Bar title="Security" />
      <div className="pad stack s6" style={{ paddingBlock: '8px 40px' }}>
        {!lock.on ? (
          <section className="card stack s4">
            <div className="row"><span className="lead"><Icon n="lock" /></span><span className="grow"><h2 className="t4">Lock the app</h2><p className="mu">Split asks for a PIN when it opens, and again after a minute away.</p></span></div>
            {canLock() ? <Btn wide icon="lock" onClick={() => open('new')}>Set a PIN</Btn> : <p className="mu">This browser cannot keep a PIN safely.</p>}
          </section>
        ) : (
          <Section title="App lock" note="The lock hides Split on this phone only. Your other devices have their own.">
            <div className="li"><span className="lead"><Icon n="lock" /></span><span className="tx"><b>The lock is on</b><small>It asks again after a minute away</small></span><Chip tone="paid" icon="check-circle">On</Chip></div>
            {(bio || lock.biometric) && <Switch icon="fingerprint" label="Fingerprint or face" note="Your phone checks it. Split never sees it" on={lock.biometric} disabled={bioBusy} onChange={on => void finger(on)} />}
            <Line icon="edit" label="Change PIN" onClick={() => open('change')} />
            <Line icon="eye-off" label="Lock now" onClick={lockNow} />
            <Line icon="trash" label="Turn off the lock" danger onClick={() => open('off')} />
          </Section>
        )}
        <Devices />
        <Banner tone="paid" icon="shield" title="Split never asks for a UPI PIN">Nor for a card number or a bank password. If someone does so in our name, do not answer.</Banner>
      </div>
      <Sheet open={!!sheet} title={{ '': '', new: 'Set a PIN', change: 'Change PIN', off: 'Turn off the lock' }[sheet]} onClose={() => setSheet('')}>
        {sheet && sheet !== 'new' && !known
          ? <PinPad key="old" title="Type your PIN now" until={lock.until} onPin={async p => {
            const bad = await checkPin(p);
            if (bad) return bad;
            if (sheet === 'change') return setKnown(true);
            setSheet('');
            await removePin();
            setLockOn(false);
            done('App lock is off');
          }} />
          : sheet && <NewPin onDone={() => { const was = sheet; done(was === 'new' ? 'App lock is on' : 'PIN changed'); setLockOn(true); }} />}
      </Sheet>
    </>
  );
}

/* ---------- where this account is signed in ---------- */

/** "Today" in the middle of a sentence. */
const small = (s: string) => s.replace(/^[TY]/, c => c.toLowerCase());

function Devices() {
  const q = useQuery<{ sessions: Session[] }>('/sessions');
  const [ask, setAsk] = useState<Session | 'others'>();
  const end = useSure(endSession);
  const list = [...(q.data?.sessions ?? [])].sort((a, b) => Number(b.current) - Number(a.current) || b.seenAt - a.seenAt);
  const others = list.filter(s => !s.current).length;
  return (
    <>
      <Section title="Signed-in devices" note="If you do not know a device, sign it out. Then check your Google account too."
        instead={!q.data && (q.loading ? <Skeleton n={2} /> : <ErrorState error={q.error} onRetry={() => void q.reload()} />)}>
        {list.map(s => (
          <div key={s.id} className="li">
            <span className="lead"><Icon n={/Windows|Mac|Linux/.test(s.device) ? 'globe' : 'smartphone'} /></span>
            <span className="tx" style={{ overflowWrap: 'anywhere' }}><b>{s.device}</b><small>{s.current ? 'You are using it now' : `Last used ${small(stamp(s.seenAt))}`}</small><small>Signed in {small(stamp(s.createdAt))}</small></span>
            {s.current ? <Chip tone="paid" icon="check-circle">This one</Chip> : <Btn kind="b3" size="sm" label={`Sign out ${s.device}`} onClick={() => setAsk(s)}>Sign out</Btn>}
          </div>
        ))}
      </Section>
      {others > 0 && <Btn kind="b4" wide icon="log-out" onClick={() => setAsk('others')}>Sign out all others ({others})</Btn>}
      <Dialog open={!!ask} title={ask === 'others' ? 'Sign out all other devices?' : `Sign out ${ask?.device ?? ''}?`} text="Split closes there and its alerts stop. You stay signed in here." yes="Sign out" danger onClose={() => setAsk(undefined)}
        onYes={async () => { await end(ask === 'others' ? {} : { id: (ask as Session).id }); await q.reload(); toast('Signed out', { icon: 'check-circle' }); }} />
    </>
  );
}

/* ---------- the lock itself ---------- */

/**
 * The shell puts every signed-in screen inside this while the lock is on (see src/ui/lock.ts).
 * What was open stays underneath, hidden, so a half typed bill is still there after the PIN.
 */
export function LockGate({ children }: { children: ReactNode }) {
  const { on, locked } = useAppLock();
  const [opened, setOpened] = useState(false);
  const free = locked === false;
  useEffect(() => {
    if (free) setOpened(true);
    // The account left this phone, or the browser cleared its storage: there is no PIN to ask for.
    if (free && !on) setLockOn(false);
  }, [free, on]);
  // Sheets, dialogs and messages live outside the pages, so they are hidden too.
  useEffect(() => {
    if (free) return;
    const out = [...document.querySelectorAll<HTMLElement>('#over, .toasts')];
    out.forEach(o => { o.style.display = 'none'; });
    return () => out.forEach(o => { o.style.display = ''; });
  }, [free]);
  // Back to where they were before the lock.
  const place = useRef<HTMLElement>(null);
  const was = useRef(free);
  useEffect(() => {
    const back = free && !was.current;
    was.current = free;
    if (back) {
      const to = place.current?.isConnected ? place.current : document.querySelector<HTMLElement>('main:not([inert])');
      to?.focus({ preventScroll: true });
    }
    if (!free) return;
    const keep = (e: FocusEvent) => { place.current = e.target as HTMLElement; };
    document.addEventListener('focusin', keep);
    return () => document.removeEventListener('focusin', keep);
  }, [free]);
  return (
    <>
      {locked && <LockScreen />}
      {(free || opened) && <div style={{ display: free ? 'contents' : 'none' }}>{children}</div>}
    </>
  );
}

function LockScreen() {
  const { biometric, until } = useAppLock();
  const box = useRef<HTMLElement>(null);
  const [forgot, setForgot] = useState(false);
  const [unsent, setUnsent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { document.title = 'Split'; box.current?.focus(); }, []);
  const leave = async () => {
    setBusy(true);
    try { await signOut({ dropUnsent: true }); setLockOn(false); } catch { setError('That did not work. Try again'); setBusy(false); }
  };
  return (
    <main ref={box} tabIndex={-1} className="page flow" aria-label="Split is locked">
      <div className="pad stack s6" style={{ margin: 'auto 0', paddingBlock: 24 }}>
        {forgot ? (
          <>
            <Illo n="secure" />
            <div className="ctr stack s2"><h1 className="t1">Forgot your PIN?</h1><p className="lede">Sign out and sign in again with Google. Then you can set a new PIN. Your bills are safe on your account.</p></div>
            {unsent > 0 && <Banner tone="owe" icon="alert-triangle" title={`${count(unsent, 'bill')} not sent yet`}>{unsent === 1 ? 'It is' : 'They are'} only on this phone, and will be deleted if you sign out.</Banner>}
            <Problem error={error} />
            <div className="stack s2"><Btn wide busy={busy} onClick={() => void leave()}>Sign out</Btn><Btn kind="" wide disabled={busy} onClick={() => setForgot(false)}>Try the PIN again</Btn></div>
          </>
        ) : (
          <>
            <div className="stack s2" style={{ justifyItems: 'center' }}><span className="mark edge" aria-hidden="true">s</span><h1 className="t2">Split is locked</h1></div>
            <PinPad title="Type your PIN" until={until} onPin={checkPin} alone />
            <div className="stack s2">
              <Problem error={error} />
              {biometric && <Btn kind="b3" wide icon="fingerprint" onClick={async () => { setError(''); if (!(await tryBiometric())) setError('That was not recognised. Use your PIN'); }}>Use fingerprint or face</Btn>}
              <Btn kind="" wide onClick={async () => { setError(''); setUnsent(await unsentBills()); setForgot(true); }}>Forgot PIN</Btn>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
