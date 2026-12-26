import { useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { MAX_TRIES, setPin, tryPin } from '../../device/appLock';
import { count, haptic, Icon, Keypad, m } from '../../ui/kit';

const SIZE = 4;

const wait = (s: number) => (s < 60 ? count(s, 'second') : s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} minutes` : count(Math.ceil(s / 3600), 'hour'));
/** Whole seconds until this time, counting down. */
function useLeft(until: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (until <= Date.now()) return;
    const t = setInterval(() => { setNow(Date.now()); if (Date.now() >= until) clearInterval(t); }, 500);
    return () => clearInterval(t);
  }, [until]);
  // The clock may have moved since the last tick.
  return Math.max(0, Math.ceil((until - Math.max(now, Date.now())) / 1000));
}

/**
 * Four dots and a keypad. `onPin` gets the four digits and answers with what went wrong, or nothing.
 * `until`: no tries before this time.
 */
export function PinPad({ title, note, until = 0, onPin, alone }: { title: string; note?: string; until?: number; onPin: (pin: string) => Promise<string | undefined | void>; /** Keys typed here go nowhere else. */ alone?: boolean }) {
  const [pin, setPinText] = useState('');
  const [error, setError] = useState('');
  const [wrong, setWrong] = useState(0);
  const busy = useRef(false);
  const alive = useRef(true);
  const still = useReducedMotion();
  const left = useLeft(until);
  // Said once when the wait starts and once when it ends. The countdown itself would never stop talking.
  const [spoken, setSpoken] = useState('');
  const waits = left > 0;
  const waited = useRef(false);
  useEffect(() => {
    if (waits) setSpoken(`Too many tries. Wait ${wait(left)}`);
    else if (waited.current) setSpoken('You can try again');
    waited.current = waits;
  }, [waits]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const key = async (k: string) => {
    if (busy.current || left > 0 || k === '.') return;
    const next = k === 'back' ? pin.slice(0, -1) : (pin + k).slice(0, SIZE);
    setPinText(next);
    if (k !== 'back') { setError(''); setSpoken(''); }
    if (next.length < SIZE) return;
    busy.current = true;
    // Long enough to see the last dot fill.
    await new Promise(r => setTimeout(r, 120));
    const bad = await onPin(next).catch(() => 'That did not work. Try again');
    busy.current = false;
    if (!alive.current) return;
    setPinText('');
    if (bad) { haptic.error(); setError(bad); setWrong(w => w + 1); }
  };
  const press = useRef(key);
  press.current = key;
  // Physical keyboards work too. Caught first, so the page underneath a lock never hears the digits.
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const digit = /^\d$/.test(e.key) || e.key === 'Backspace';
      if (alone && !['Tab', 'Enter', ' '].includes(e.key)) e.stopPropagation();
      if (e.ctrlKey || e.metaKey || e.altKey || !digit) return;
      e.preventDefault();
      void press.current(e.key === 'Backspace' ? 'back' : e.key);
    };
    window.addEventListener('keydown', f, true);
    return () => window.removeEventListener('keydown', f, true);
  }, [alone]);
  return (
    <div className="stack s4" role="group" aria-label={title} style={{ width: '100%', maxWidth: 320, margin: '0 auto' }}>
      <div className="ctr stack s2" role="status"><p className="bl">{title}</p>{note && !error && !left && <p className="mu">{note}</p>}
        {error && !left && <p className="prob" style={{ justifyContent: 'center' }}><Icon n="alert-circle" />{error}</p>}<span className="sr">{spoken}</span></div>
      {left > 0 && <p className="prob" aria-hidden="true" style={{ justifyContent: 'center' }}><Icon n="clock" />Too many tries. Wait {wait(left)}</p>}
      <m.div key={wrong} className="row" style={{ justifyContent: 'center', gap: 16, height: 32 }} role="img" aria-label={`${pin.length} of ${SIZE} digits typed`} animate={{ x: wrong && !still ? [0, -10, 8, -4, 0] : 0 }} transition={{ duration: 0.3 }}>
        {Array.from({ length: SIZE }, (_, i) => <i key={i} style={{ width: 16, height: 16, borderRadius: 8, border: '2px solid var(--primary-d)', background: i < pin.length ? 'var(--primary-d)' : 'transparent' }} />)}
      </m.div>
      <div inert={left > 0} style={{ opacity: left > 0 ? 0.4 : 1 }}><Keypad onKey={k => void key(k)} left={<span />} /></div>
    </div>
  );
}

/** One try at the PIN, in words. Nothing when it was right. */
export async function checkPin(pin: string): Promise<string | undefined> {
  const r = await tryPin(pin);
  if (r.ok || r.signedOut) return undefined;
  return r.triesLeft <= 3 ? `Wrong PIN. After ${count(r.triesLeft, 'more try', 'more tries')} this phone signs out` : r.triesLeft < MAX_TRIES - 1 ? `Wrong PIN. ${r.triesLeft} tries left` : 'Wrong PIN. Try again';
}

/** Choose a PIN and type it again. */
export function NewPin({ onDone }: { onDone: () => void }) {
  const [first, setFirst] = useState('');
  const [missed, setMissed] = useState(false);
  return first
    ? <PinPad key="again" title="Type the same PIN again" onPin={async p => { if (p !== first) { haptic.error(); setMissed(true); setFirst(''); return; } await setPin(p); haptic.success(); onDone(); }} />
    : <PinPad key="new" title={missed ? 'Those did not match. Choose a 4 digit PIN' : 'Choose a 4 digit PIN'} note="Not your UPI PIN or a bank PIN" onPin={async p => { if (/^(\d)\1{3}$/.test(p) || '0123456789'.includes(p)) return 'That is easy to guess. Choose another'; setFirst(p); }} />;
}
