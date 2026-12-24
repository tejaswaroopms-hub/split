import { animate, AnimatePresence, useDragControls, useMotionValue, useReducedMotion, useTransform } from 'motion/react';
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isoDate, parseDate, today } from '../../shared/money/format';
import { openLayer } from '../nav';
import { EASE, explain, haptic, Icon, m, POP, SPRING, type IconName } from './base';
import { Btn, IconBtn } from './controls';
import { Problem } from './show';

/* ---------- sheets, dialogs ---------- */

/** Anything that floats sits above the pages, so it never scrolls or slides with them. */
export const Over = ({ children }: { children: ReactNode }) => createPortal(children, document.getElementById('over')!);

const open: object[] = [];
/** The phone's back button and Escape both close the one on top. */
function useLayer(onClose: () => void) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const me = {};
    open.push(me);
    const leave = openLayer(() => latest.current());
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && open.at(-1) === me) { e.preventDefault(); latest.current(); } };
    window.addEventListener('keydown', esc);
    return () => { open.splice(open.indexOf(me), 1); leave(); window.removeEventListener('keydown', esc); };
  }, []);
}

const CAN_FOCUS = 'a[href], button:not(:disabled), input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';
function Focus({ children, className, label, style, ...rest }: { children: ReactNode; className: string; label: string; style?: CSSProperties } & Record<string, unknown>) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current!;
    const before = document.activeElement as HTMLElement | null;
    if (!box.contains(before)) box.focus({ preventScroll: true });
    return () => {
      // Give focus back, unless it has already moved on to something else.
      const now = document.activeElement;
      if (now && now !== document.body && !box.contains(now)) return;
      if (before?.isConnected && !box.contains(before)) before.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>('main')?.focus({ preventScroll: true });
    };
  }, []);
  const trap = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const all = [...ref.current!.querySelectorAll<HTMLElement>(CAN_FOCUS)].filter(x => x.tabIndex >= 0 && x.getClientRects().length);
    if (!all.length) return e.preventDefault();
    const [first, last] = [all[0], all[all.length - 1]];
    const at = document.activeElement;
    if (e.shiftKey ? at === first || at === ref.current : at === last) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
  };
  return <m.div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label} className={className} style={{ outline: 'none', ...style }} onKeyDown={trap} {...rest}>{children}</m.div>;
}

interface SheetProps { title: string; onClose: () => void; children: ReactNode }
function SheetBody({ title, onClose, children }: SheetProps) {
  useLayer(onClose);
  const drag = useDragControls();
  return (
    <Over>
      <m.div className="dim" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
      <Focus className="sht" label={title} initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }} transition={{ type: 'spring', stiffness: 380, damping: 38 }}
        drag="y" dragControls={drag} dragListener={false} dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0.04, bottom: 1 }}
        onDragEnd={(_: unknown, i: { offset: { y: number }; velocity: { y: number } }) => (i.offset.y > 110 || i.velocity.y > 600) && onClose()}>
        <div className="grabber" onPointerDown={e => drag.start(e)}>
          <div className="grab" />
          <div className="row between">
            <h2 className="t3">{title}</h2>
            <span onPointerDown={e => e.stopPropagation()}><IconBtn n="x" label="Close" kind="g" onClick={onClose} /></span>
          </div>
        </div>
        <div className="body">{children}</div>
      </Focus>
    </Over>
  );
}
export const Sheet = ({ open, ...p }: SheetProps & { open: boolean }) => <AnimatePresence>{open && <SheetBody key="sheet" {...p} />}</AnimatePresence>;

/** `onYes` may save something: the dialog waits for it, and stays open with the reason when it fails (throws or answers false). */
interface DialogProps { title: string; text: ReactNode; yes: string; no?: string; danger?: boolean; onYes: () => unknown; onClose: () => void; children?: ReactNode }
function DialogBody({ title, text, yes, no, danger, onYes, onClose, children }: DialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { if (!busy) onClose(); };
  useLayer(close);
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      if ((await onYes()) === false) throw null;
      onClose();
    } catch (e) {
      haptic.error();
      setError(explain(e));
      setBusy(false);
    }
  };
  return (
    <Over>
      <m.div className="dim" style={{ zIndex: 50 }} onClick={close} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
      <div className="dlg-w" style={{ pointerEvents: 'none' }}>
        <Focus className="dlg" label={title} style={{ pointerEvents: 'auto' }} initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }} transition={SPRING}>
          <h2 className="t4">{title}</h2>
          <div className="mu" style={{ margin: '4px 0 16px' }}>{text}</div>
          {children && <div style={{ marginBottom: 16 }}>{children}</div>}
          {error && <div style={{ marginBottom: 12 }}><Problem error={error} /></div>}
          <div className="pair">
            <Btn kind="b3" size="md" wide disabled={busy} onClick={onClose}>{no ?? 'Cancel'}</Btn>
            <Btn kind={danger ? 'b5' : 'b1'} size="md" wide busy={busy} onClick={() => void go()}>{yes}</Btn>
          </div>
        </Focus>
      </div>
    </Over>
  );
}
export const Dialog = ({ open, ...p }: DialogProps & { open: boolean }) => <AnimatePresence>{open && <DialogBody key="dialog" {...p} />}</AnimatePresence>;

export const ActionRow = ({ icon, label, note, danger, disabled, onClick }: { icon: IconName; label: string; note?: string; danger?: boolean; disabled?: boolean; onClick: () => void }) => (
  <button type="button" className={`li ${danger ? 'tx-w' : ''}`} style={{ paddingInline: 4, background: 'none' }} disabled={disabled} onClick={() => { haptic.tap(); onClick(); }}>
    <Icon n={icon} /><span className="tx"><b>{label}</b>{note && <small>{note}</small>}</span>
  </button>
);

/* ---------- two versions of one thing ---------- */

export interface ConflictField<T> { label: string; show: (v: T) => string }
interface ConflictProps<T> { mine: T; latest: T; fields: ConflictField<T>[]; by?: string; busy?: boolean; onKeepMine: () => void; onUseLatest: () => void; onClose: () => void }
/** Someone else saved first. Shows only what is different, and the person decides. */
export function ConflictSheet<T>({ open, mine, latest, fields, by = 'Someone else', busy, onKeepMine, onUseLatest, onClose }: ConflictProps<T> & { open: boolean }) {
  const rows = open ? fields.map(f => [f.label, f.show(mine) || 'None', f.show(latest) || 'None']).filter(r => r[1] !== r[2]) : [];
  return (
    <Sheet open={open} title="This was changed" onClose={onClose}>
      <div className="stack s4">
        <p className="lede">{by} saved a change while you were editing. {rows.length ? 'Choose which one to keep.' : 'Both versions say the same.'}</p>
        {rows.length > 0 && (
          <table className="vs">
            <thead><tr><th scope="col">Yours</th><th scope="col">Saved now</th></tr></thead>
            <tbody>{rows.map(([label, a, b]) => <Fragment key={label}><tr><th scope="rowgroup" colSpan={2}>{label}</th></tr><tr><td>{a}</td><td>{b}</td></tr></Fragment>)}</tbody>
          </table>
        )}
        <div className="stack s2"><Btn wide busy={busy} onClick={onKeepMine}>Keep mine</Btn><Btn kind="b3" wide disabled={busy} onClick={onUseLatest}>Use the saved one</Btn></div>
      </div>
    </Sheet>
  );
}

/* ---------- toasts ---------- */

interface ToastItem { id: number; text: string; icon?: IconName; action?: string; onAction?: () => void }
let shown: ToastItem | null = null;
let tell: ((t: ToastItem | null) => void) | null = null;
let ids = 0;
/** A short message. With an action it stays longer. */
export function toast(text: string, o: Omit<ToastItem, 'id' | 'text'> = {}) {
  shown = { id: ++ids, text, ...o };
  tell?.(shown);
}
const drop = (id: number) => { if (shown?.id === id) tell?.((shown = null)); };
export function Toasts({ high }: { high?: boolean }) {
  const [t, setT] = useState(shown);
  const [held, setHeld] = useState(false);
  useEffect(() => { tell = setT; setT(shown); return () => { tell = null; }; }, []);
  useEffect(() => {
    if (!t || held) return;
    const timer = setTimeout(() => drop(t.id), t.action ? 8000 : 4000);
    return () => clearTimeout(timer);
  }, [t, held]);
  useEffect(() => { if (!t) setHeld(false); }, [t]);
  return (
    <div className={`toasts ${high ? 'high' : ''}`} role="status" aria-live="polite">
      <AnimatePresence mode="popLayout">
        {t && (
          <m.div key={t.id} className="toast" initial={{ y: 40, opacity: 0, scale: 0.94 }} animate={{ y: 0, opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.94 }} transition={SPRING}
            onFocus={() => setHeld(true)} onBlur={() => setHeld(false)} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}>
            <span className="row s2">{t.icon && <Icon n={t.icon} />}{t.text}</span>
            {t.action && <button type="button" onClick={() => { t.onAction?.(); drop(t.id); }}>{t.action}</button>}
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ---------- date ---------- */

const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' });
const spoken = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
interface DateProps { value: string; onPick: (d: string) => void; onClose: () => void; future?: boolean }
export const DateSheet = ({ open, ...p }: DateProps & { open: boolean }) => <Sheet open={open} title="Date" onClose={p.onClose}><Calendar {...p} /></Sheet>;
function Calendar({ value, onPick, onClose, future }: DateProps) {
  const [month, setMonth] = useState(() => { const d = parseDate(value); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [at, setAt] = useState(value);
  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const now = today();
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const iso = (n: number) => isoDate(new Date(month.getFullYear(), month.getMonth(), n));
  const off = (d: string) => !future && d > now;
  const move = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const pick = (d: string) => { haptic.pick(); onPick(d); onClose(); };
  const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDate(d); };
  // One Tab stop for the whole month: the chosen day when it is here, otherwise the first.
  const stop = at.slice(0, 7) === iso(1).slice(0, 7) && !off(at) ? at : iso(1);
  useEffect(() => { if (moved.current) { moved.current = false; grid.current?.querySelector<HTMLElement>(`[data-d="${at}"]`)?.focus(); } }, [at, month]);
  const keys = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    const from = (e.target as HTMLElement).dataset.d;
    if (!step || !from) return;
    e.preventDefault();
    const d = parseDate(from);
    d.setDate(d.getDate() + step);
    if (off(isoDate(d))) return;
    moved.current = true;
    setAt(isoDate(d));
    setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
  };
  return (
    <div className="stack s2">
      <div className="pair"><Btn kind="b3" size="md" onClick={() => pick(day(0))}>Today</Btn><Btn kind="b3" size="md" onClick={() => pick(day(-1))}>Yesterday</Btn></div>
      <div className="row between">
        <IconBtn n="chevron-left" label="Previous month" onClick={() => move(-1)} />
        <b className="t4" aria-live="polite">{monthName.format(month)}</b>
        <IconBtn n="chevron" label="Next month" disabled={off(iso(days + 1))} onClick={() => move(1)} />
      </div>
      <div className="cal" ref={grid} role="group" aria-label={monthName.format(month)} onKeyDown={keys}>
        {DAYS.map(d => <span key={d} className="h" aria-hidden="true">{d[0]}</span>)}
        {Array.from({ length: days }, (_, i) => {
          const d = iso(i + 1);
          return (
            <button key={d} type="button" data-d={d} disabled={off(d)} tabIndex={d === stop ? 0 : -1} aria-label={spoken.format(parseDate(d)) + (d === now ? ', today' : '')} aria-pressed={d === value} aria-current={d === now ? 'date' : undefined}
              className={d === value ? 's' : d === now ? 't' : ''} style={i === 0 ? { gridColumn: ((month.getDay() + 6) % 7) + 1 } : undefined} onClick={() => pick(d)}>{i + 1}</button>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- swipes ---------- */

interface SwipeProps { label: string; /** Words on the button for people who tap. */ tapLabel?: string; onDone: () => unknown; disabled?: boolean }
/**
 * Swipe to record something, with a button that does the same.
 * `onDone` may be a promise. If it throws or answers false, the knob goes back and it can be tried again.
 */
export function SwipeConfirm({ label, tapLabel = 'Confirm without swiping', onDone, disabled }: SwipeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(300);
  const [state, setState] = useState<'ready' | 'busy' | 'done'>('ready');
  const [error, setError] = useState('');
  const x = useMotionValue(0);
  const end = Math.max(1, w - 56);
  const fill = useTransform(x, [0, end], [0, 1]);
  const fade = useTransform(x, [0, end * 0.5], [1, 0]);
  const running = useRef(false);
  const alive = useRef(true);
  useLayoutEffect(() => {
    alive.current = true;
    const r = new ResizeObserver(() => ref.current && setW(ref.current.offsetWidth));
    r.observe(ref.current!);
    return () => { alive.current = false; r.disconnect(); };
  }, []);
  const home = () => animate(x, 0, { duration: 0.25, ease: EASE });
  const finish = async () => {
    if (running.current || disabled) return;
    running.current = true;
    setError('');
    setState('busy');
    haptic.tap();
    animate(x, end, { duration: 0.18 });
    try {
      if ((await onDone()) === false) throw null;
      haptic.success();
      if (alive.current) setState('done');
    } catch (e) {
      haptic.error();
      running.current = false;
      if (!alive.current) return;
      setError(explain(e));
      setState('ready');
      home();
    }
  };
  const idle = state === 'ready' && !disabled;
  return (
    <div className="stack s2">
      <Problem error={error} />
      <div ref={ref} className="track" aria-hidden="true" style={{ opacity: disabled ? 0.4 : 1 }}>
        <m.i className="fill" style={{ scaleX: fill }} />
        <m.span style={{ opacity: fade }}>{label}</m.span>
        <m.div className="knob" style={{ x }} drag={idle ? 'x' : false} dragConstraints={{ left: 0, right: end }} dragElastic={0} dragMomentum={false} whileTap={idle ? { scale: 0.94 } : undefined}
          onDragEnd={() => (x.get() >= end * 0.85 ? void finish() : home())}>
          {state === 'busy' ? <i className="spin" /> : <Icon n={state === 'done' ? 'check' : 'chevron'} />}
        </m.div>
      </div>
      <Btn kind="" size="md" wide disabled={disabled || state === 'done'} busy={state === 'busy'} onClick={() => void finish()}>{state === 'done' ? 'Done' : tapLabel}</Btn>
    </div>
  );
}

export interface SwipeAction { label: string; icon: IconName; danger?: boolean; onClick: () => void }
/** A list row that slides aside to show actions. The More button offers the same ones. Put one `li` row inside. */
export function SwipeRow({ actions, name, children }: { actions: SwipeAction[]; /** Who or what the row is about, for the More button. */ name: string; children: ReactNode }) {
  const x = useMotionValue(0);
  const [out, setOut] = useState(false);
  const [more, setMore] = useState(false);
  const dragged = useRef(false);
  const wide = actions.length * 72;
  const slide = (to: boolean) => { setOut(to); animate(x, to ? -wide : 0, { duration: 0.25, ease: EASE }); };
  const act = (a: SwipeAction) => { haptic.tap(); slide(false); setMore(false); a.onClick(); };
  return (
    <div className="swipe">
      <div className="acts" inert={!out}>{actions.map(a => <button key={a.label} type="button" className={a.danger ? 'bad' : ''} onClick={() => act(a)}><Icon n={a.icon} />{a.label}</button>)}</div>
      <m.div className="front" style={{ x }} drag="x" dragDirectionLock dragConstraints={{ left: -wide, right: 0 }} dragElastic={0.05} dragMomentum={false}
        onDragStart={() => { dragged.current = true; }}
        onDragEnd={(_, i) => { slide(i.velocity.x < -300 || (i.velocity.x < 300 && x.get() < -wide / 2)); setTimeout(() => { dragged.current = false; }, 0); }}
        onClickCapture={e => { if (dragged.current || out) { e.preventDefault(); e.stopPropagation(); if (out) slide(false); } }}>
        {children}
        <IconBtn n="more" kind="g" label={`More for ${name}`} onClick={() => setMore(true)} />
      </m.div>
      <Sheet open={more} title={name} onClose={() => setMore(false)}>{actions.map(a => <ActionRow key={a.label} icon={a.icon} label={a.label} danger={a.danger} onClick={() => act(a)} />)}</Sheet>
    </div>
  );
}

/* ---------- success moment ---------- */

/** Short celebration: a tick lands and coins fly out. Tap to skip it. */
export function Done({ title, text, onEnd }: { title: string; text: string; onEnd: () => void }) {
  const still = useReducedMotion();
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    haptic.success();
    const t = setTimeout(() => end.current(), 1700);
    return () => clearTimeout(t);
  }, []);
  const coins = useMemo(() => Array.from({ length: 14 }, (_, i) => {
    const a = (i / 14) * Math.PI * 2 + 0.2;
    const far = 120 + (i % 3) * 42;
    return { x: Math.cos(a) * far, y: Math.sin(a) * far, r: 120 + i * 40, s: 20 + (i % 3) * 7 };
  }), []);
  return (
    <Over><m.div className="done" role="status" onClick={() => end.current()} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25, ease: EASE }}>
      <div style={{ position: 'relative', display: 'grid', placeItems: 'center' }}>
        {!still && coins.map((c, i) => (
          <m.span key={i} className="coin" aria-hidden="true" initial={{ x: 0, y: 0, opacity: 0, scale: 0 }} animate={{ x: c.x, y: [0, c.y, c.y + 50], opacity: [0, 1, 0], scale: [0, 1, 0.8], rotate: c.r }} transition={{ duration: 1.25, delay: 0.2, ease: 'easeOut' }} style={{ width: c.s, height: c.s }}>₹</m.span>
        ))}
        <m.div className="disc" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ ...POP, delay: 0.05 }}>
          <m.span initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={{ ...POP, delay: 0.2 }}><Icon n="check" s={60} /></m.span>
        </m.div>
      </div>
      <m.h2 className="t2" initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.25, ease: EASE }}>{title}</m.h2>
      <m.p className="bl" initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.32, ease: EASE }}>{text}</m.p>
    </m.div></Over>
  );
}

/* ---------- receipt images ---------- */

function ViewerBody({ url, onClose }: { url: string; onClose: () => void }) {
  useLayer(onClose);
  return (
    <Over><Focus className="viewer" label="Receipt image" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <m.img src={url} alt="Receipt" initial={{ scale: 0.8 }} animate={{ scale: 1 }} transition={SPRING} drag="y" dragConstraints={{ top: 0, bottom: 0 }} dragElastic={0.6} onDragEnd={(_, i) => Math.abs(i.offset.y) > 100 && onClose()} />
      <IconBtn n="x" label="Close" onClick={onClose} />
    </Focus></Over>
  );
}
export const Viewer = ({ url, open, onClose }: { url?: string | null; open: boolean; onClose: () => void }) => <AnimatePresence>{open && url && <ViewerBody key="viewer" url={url} onClose={onClose} />}</AnimatePresence>;

/** `url` is empty while the picture loads; `missing` says why there is none. */
export function ReceiptRow({ url, missing, onRemove }: { url?: string | null; missing?: string; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <div className="att full">
        <button type="button" className="row grow" style={{ minHeight: 56 }} onClick={() => setOpen(true)} disabled={!url} aria-describedby={id}>
          {url ? <img src={url} alt="" /> : <span className="lead"><Icon n="image" /></span>}
          <span><b className="bl" style={{ color: 'var(--text)' }}>Receipt</b><span id={id} style={{ display: 'block' }}>{url ? 'Tap to enlarge' : missing ?? 'Loading'}</span></span>
        </button>
        {onRemove ? <IconBtn n="x" label="Remove receipt" kind="g" onClick={onRemove} /> : url && <Icon n="chevron" />}
      </div>
      <Viewer url={url} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
