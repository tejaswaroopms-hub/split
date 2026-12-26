import { useId, useLayoutEffect, useRef, useEffect, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { fromPaise, groupTyped, toPaise } from '../../shared/money/format';
import { haptic, Icon, m, SPRING, type IconName } from './base';

/* ---------- buttons ---------- */

interface BtnProps {
  /** b1 main, b2 outline, b3 tonal, b4 delete outline, b5 delete, bw and bg on a gradient, '' plain. */
  kind?: 'b1' | 'b2' | 'b3' | 'b4' | 'b5' | 'bw' | 'bg' | '';
  size?: '' | 'sm' | 'md';
  icon?: IconName;
  wide?: boolean;
  disabled?: boolean;
  /** Shows a spinner and ignores taps while something is being saved. */
  busy?: boolean;
  /** For screen readers, when the words on the button are not enough. */
  label?: string;
  onClick?: () => void;
  children: ReactNode;
  type?: 'button' | 'submit';
}
export const Btn = ({ kind = 'b1', size = '', icon, wide, disabled, busy, label, onClick, children, type = 'button' }: BtnProps) => (
  <m.button type={type} className={`btn ${kind} ${size} ${wide ? 'blk' : ''}`} disabled={disabled} aria-busy={busy || undefined} aria-label={label} whileTap={busy ? undefined : { scale: 0.97 }} transition={{ duration: 0.1 }}
    onClick={e => { if (busy) return e.preventDefault(); haptic.tap(); onClick?.(); }}>
    {icon && <Icon n={icon} />}
    <span>{children}</span>
    {busy && <i className="spin" aria-hidden="true" />}
  </m.button>
);

export const IconBtn = ({ n, label, kind = '', onClick, badge, disabled }: { n: IconName; label: string; kind?: '' | 't' | 'g' | 'f'; onClick?: () => void; badge?: number; disabled?: boolean }) => (
  <m.button type="button" className={`ibt ${kind}`} aria-label={badge ? `${label}, ${badge} new` : label} disabled={disabled} whileTap={{ scale: 0.9 }} onClick={() => { haptic.tap(); onClick?.(); }}>
    <Icon n={n} />
    {!!badge && <span className="bdg">{badge > 99 ? '99+' : badge}</span>}
  </m.button>
);

/** Small pill that turns a filter on or off. Put several in a `fcs` box. */
export const FilterChip = ({ on, icon, children, onClick, disabled }: { on: boolean; icon?: IconName; children: ReactNode; onClick: () => void; disabled?: boolean }) => (
  <button type="button" className={`fc ${on ? 'on' : ''}`} aria-pressed={on} disabled={disabled} onClick={() => { haptic.pick(); onClick(); }}>{icon ? <Icon n={icon} /> : on && <Icon n="check" />}{children}</button>
);

/* ---------- choosing one ---------- */

/** Arrow keys, Home and End move the choice, as in any radio group or tab list. */
function arrows(e: KeyboardEvent<HTMLElement>) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (step === undefined && e.key !== 'Home' && e.key !== 'End') return;
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]:not(:disabled), [role=tab]:not(:disabled)')];
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  e.preventDefault();
  const next = all[step === undefined ? (e.key === 'Home' ? 0 : all.length - 1) : (at + step + all.length) % all.length];
  next.focus();
  next.click();
}
/** Tab stops at the chosen one, or at the first when nothing is chosen. */
const stop = (chosen: boolean, none: boolean, i: number) => (chosen || (none && i === 0) ? 0 : -1);

export function Segmented<T extends string>({ value, options, onChange, id, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; id: string; label?: string }) {
  const none = !options.some(o => o[0] === value);
  return (
    <div className="seg" role="radiogroup" aria-label={label ?? id} onKeyDown={arrows}>
      {options.map(([v, text], i) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} tabIndex={stop(v === value, none, i)} onClick={() => { haptic.pick(); onChange(v); }}>
          {v === value && <m.i className="pill" layoutId={'seg-' + id} transition={SPRING} />}
          <span>{text}</span>
        </button>
      ))}
    </div>
  );
}

/** Put this on the box with the content of the chosen tab. */
export const panelOf = (id: string, tab: string) => ({ id: 'panel-' + id, role: 'tabpanel' as const, 'aria-labelledby': `tab-${id}-${tab}` });
export function Tabs<T extends string>({ value, options, onChange, id, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; id: string; label?: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label ?? id} onKeyDown={arrows}>
      {options.map(([v, text], i) => (
        <button key={v} type="button" role="tab" id={`tab-${id}-${v}`} aria-controls={v === value ? 'panel-' + id : undefined} aria-selected={v === value} tabIndex={stop(v === value, !options.some(o => o[0] === value), i)} onClick={() => { haptic.pick(); onChange(v); }}>
          {text}{v === value && <m.i layoutId={'tabs-' + id} transition={SPRING} />}
        </button>
      ))}
    </div>
  );
}

export interface Choice<T extends string> { value: T; label: string; note?: ReactNode; right?: ReactNode; disabled?: boolean }
/** Choices with room for a note under each one. */
export function Radios<T extends string>({ label, value, options, onChange }: { label: string; value?: T; options: Choice<T>[]; onChange: (v: T) => void }) {
  const none = !options.some(o => o.value === value);
  return (
    <div className="stack s2" role="radiogroup" aria-label={label} onKeyDown={arrows}>
      {options.map((o, i) => (
        <button key={o.value} type="button" role="radio" className="rad" aria-checked={o.value === value} disabled={o.disabled} tabIndex={stop(o.value === value, none, i)} onClick={() => { haptic.pick(); onChange(o.value); }}>
          <span className="tx"><b>{o.label}</b>{o.note && <small>{o.note}</small>}</span>{o.right}
        </button>
      ))}
    </div>
  );
}

/* ---------- on and off ---------- */

export const Switch = ({ label, note, on, onChange, icon, disabled }: { label: string; note?: ReactNode; on: boolean; onChange: (on: boolean) => void; icon?: IconName; disabled?: boolean }) => (
  <label className="li" style={{ cursor: 'pointer' }}>{icon && <span className="lead"><Icon n={icon} /></span>}<span className="tx"><b>{label}</b>{note && <small>{note}</small>}</span><input className="tg" type="checkbox" role="switch" checked={on} disabled={disabled} onChange={e => { haptic.tap(); onChange(e.target.checked); }} /></label>
);
/** A list row with a tick box at the end. */
export const CheckRow = ({ lead, label, note, on, onChange, disabled }: { lead?: ReactNode; label: string; note?: ReactNode; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) => (
  <label className="li" style={{ cursor: 'pointer' }}>{lead}<span className="tx"><b className="cut">{label}</b>{note && <small className="cut">{note}</small>}</span><input className="cb" type="checkbox" checked={on} disabled={disabled} onChange={e => { haptic.pick(); onChange(e.target.checked); }} /></label>
);
export const Stepper = ({ label, value, min = 0, max = 99, onChange }: { label: string; value: number; min?: number; max?: number; onChange: (n: number) => void }) => (
  <span className="qty" role="group" aria-label={label}>
    <button type="button" aria-label={`Less, ${label}`} disabled={value <= min} onClick={() => { haptic.pick(); onChange(value - 1); }}><Icon n="minus" /></button>
    <b className="num" aria-live="polite">{value}</b>
    <button type="button" aria-label={`More, ${label}`} disabled={value >= max} onClick={() => { haptic.pick(); onChange(value + 1); }}><Icon n="plus" /></button>
  </span>
);

/* ---------- text fields ---------- */

/** Label, help and error around any input inside it. The input is told about them, so screen readers say them too. */
export function Field({ label, error, help, children }: { label: string; error?: string; help?: ReactNode; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const input = box.current!.querySelector<HTMLInputElement>('input:not([type=file]), textarea, select');
    if (!input) return;
    input.id ||= id;
    box.current!.querySelector('label')!.htmlFor = input.id;
    input.toggleAttribute('aria-invalid', !!error);
    if (error) input.setAttribute('aria-invalid', 'true');
    if (error || help) input.setAttribute('aria-describedby', id + '-hint');
    else input.removeAttribute('aria-describedby');
  });
  return (
    <div ref={box} className={error ? 'bad' : undefined}>
      <label className="lb">{label}</label>
      {children}
      <span id={id + '-hint'} className={`hp ${error ? 'e' : ''}`} role={error ? 'alert' : undefined} hidden={!error && !help}>{error ? <><Icon n="alert-circle" />{error}</> : help ? <><Icon n="info" /><span>{help}</span></> : null}</span>
    </div>
  );
}
type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>;
export const TextField = ({ label, value, onChange, error, help, icon, after, ...input }: { label: string; value: string; onChange: (v: string) => void; error?: string; help?: ReactNode; icon?: IconName; after?: ReactNode } & InputProps) => (
  <Field label={label} error={error} help={help}>
    <span className={`fld ${error ? 'e' : ''}`}>{icon && <Icon n={icon} />}<input {...input} value={value} onChange={e => onChange(e.target.value)} />{after}</span>
  </Field>
);
export const TextArea = ({ label, value, onChange, error, help, placeholder, maxLength = 500 }: { label: string; value: string; onChange: (v: string) => void; error?: string; help?: ReactNode; placeholder?: string; maxLength?: number }) => (
  <Field label={label} error={error} help={help}><span className={`fld ${error ? 'e' : ''}`}><textarea value={value} maxLength={maxLength} placeholder={placeholder} onChange={e => onChange(e.target.value)} /></span></Field>
);
export const Search = ({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) => (
  <div className="fld" role="search"><Icon n="search" /><input type="search" value={value} placeholder={placeholder} aria-label={placeholder} autoComplete="off" onChange={e => onChange(e.target.value)} />{value && <IconBtn n="x" label="Clear search" kind="g" onClick={() => onChange('')} />}</div>
);

/* ---------- amounts ---------- */

export function Keypad({ onKey, left }: { onKey: (k: string) => void; left?: ReactNode }) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'];
  return (
    <div className="kp">
      {keys.map(k =>
        k === '.' && left !== undefined ? <div key={k} style={{ display: 'grid' }}>{left}</div> : (
          <m.button key={k} type="button" aria-label={k === 'back' ? 'Delete' : k === '.' ? 'Decimal point' : k} whileTap={{ scale: 0.94 }} onClick={() => { haptic.pick(); onKey(k); }}>
            {k === 'back' ? <Icon n="backspace" /> : k}
          </m.button>
        ),
      )}
    </div>
  );
}

/** Physical keyboards work too. */
export function useKeys(onKey: (k: string) => void, onEnter?: () => void) {
  useEffect(() => {
    const f = (e: globalThis.KeyboardEvent) => {
      const at = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(at.tagName)) return;
      if (/^\d$/.test(e.key) || e.key === '.') onKey(e.key);
      else if (e.key === 'Backspace') onKey('back');
      else if (e.key === 'Enter' && !/BUTTON|^A$/.test(at.tagName)) onEnter?.();
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  });
}

interface MoneyProps { label: string; value: number; percent?: boolean; onChange: (v: number) => void; big?: boolean; pinned?: boolean; wrong?: boolean; autoFocus?: boolean; disabled?: boolean; /** The id of the text that says what is wrong or what is left. */ describedBy?: string }
/** Type an amount (or a percent) right where it is shown. `value` is paise, or hundredths of a percent. */
export function MoneyInput({ label, value, percent, onChange, big, pinned, wrong, autoFocus, disabled, describedBy }: MoneyProps) {
  const [typing, setTyping] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const just = useRef(false);
  // Selected at once, so the first key replaces the old amount and no key is lost.
  useLayoutEffect(() => { if (just.current) { just.current = false; box.current?.select(); } }, [typing]);
  const shown = value ? groupTyped(fromPaise(value)) : '';
  return (
    <label className={`mf num ${big ? 'big' : ''} ${pinned ? 'pin' : ''} ${wrong ? 'e' : ''} ${disabled ? 'd' : ''} ${!big && shown.length > 9 ? 'long' : ''}`}>
      {!percent && <span aria-hidden="true">₹</span>}
      <input ref={box} inputMode="decimal" autoComplete="off" autoFocus={autoFocus} aria-label={label} aria-invalid={wrong || undefined} aria-describedby={describedBy} disabled={disabled} placeholder="0" value={typing ?? shown}
        onFocus={e => { const old = value ? fromPaise(value) : ''; just.current = true; setTyping(old); const el = e.target; /* A tap puts the cursor in the text just after this. Select again, unless typing has started. */ setTimeout(() => { if (el.value === old) el.select(); }, 0); }}
        onBlur={() => setTyping(null)}
        onChange={e => {
          const t = e.target.value.replace(/[^\d.]/g, '');
          // Up to ₹99,99,999.99, or 100%.
          if (!(percent ? /^(\d{0,2}(\.\d{0,2})?|100)$/ : /^\d{0,7}(\.\d{0,2})?$/).test(t)) return;
          setTyping(t);
          onChange(toPaise(t));
        }} />
      {percent && <span aria-hidden="true">%</span>}
    </label>
  );
}

/** Hidden file input behind a normal button. */
export function PickImage({ children, camera, onFile, className = 'att' }: { children: ReactNode; camera?: boolean; onFile: (f: File) => void; className?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} onClick={() => ref.current?.click()}>{children}</button>
      <input ref={ref} type="file" accept="image/*" hidden {...(camera ? { capture: 'environment' as const } : {})} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
    </>
  );
}
