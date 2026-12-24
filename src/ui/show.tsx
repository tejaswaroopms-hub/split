import { type ReactNode } from 'react';
import type { PaymentStatus } from '../../shared/money/types';
import type { Person, Reply } from '../../shared/api';
import type { Paise } from '../../shared/money/types';
import { rupees, rupeesExact } from '../../shared/money/format';
import type { IllName } from '../design/illustrations';
import { back } from '../nav';
import { EASE, Icon, Illo, m, type IconName } from './base';
import { Btn, IconBtn } from './controls';

/* ---------- top of a screen ---------- */

export const Bar = ({ title, onBack, right, closeIcon }: { title?: ReactNode; onBack?: () => void; right?: ReactNode; closeIcon?: boolean }) => (
  <header className="bar">
    <IconBtn n={closeIcon ? 'x' : 'chevron-left'} label={closeIcon ? 'Close' : 'Back'} onClick={onBack ?? (() => back())} />
    {title ? <h1 className="mid t4 cut">{title}</h1> : <span className="mid" />}
    {right ?? <span className="sp" />}
  </header>
);

/** Top of a full page form: what it is, and how far along you are. */
export const FormHead = ({ icon, title, text, step, of = 4, right, onClose }: { icon: IconName; title: string; text: string; step?: number; of?: number; right?: ReactNode; onClose?: () => void }) => (
  <>
    <header className="fhead">
      <span className="lead"><Icon n={icon} /></span>
      <span className="grow"><h1 className="t4 cut">{title}</h1><span className="mu cut" style={{ display: 'block' }}>{text}</span></span>
      {right}<IconBtn n="x" label="Close" onClick={onClose ?? (() => back())} />
    </header>
    {step !== undefined && <div className="pad" style={{ paddingBottom: 12 }}><Steps at={step} of={of} label={`${step} of ${of} parts ready`} /></div>}
  </>
);
export const Steps = ({ at, of, label = `Step ${at} of ${of}` }: { at: number; of: number; label?: string }) => <div className="stp" role="img" aria-label={label}>{Array.from({ length: of }, (_, i) => <i key={i} className={i < at ? 'd' : ''} />)}</div>;

export const Head = ({ children, action, onAction }: { children: ReactNode; action?: string; onAction?: () => void }) => (
  <div className="row between" style={{ minHeight: 48 }}>
    <h2 className="t3">{children}</h2>
    {action && <button type="button" className="lk" onClick={onAction}>{action}<Icon n="chevron" s={18} /></button>}
  </div>
);

/* ---------- people ---------- */

export type Face = Pick<Person, 'name' | 'color'> & Partial<Pick<Person, 'photo' | 'kind'>>;
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(w => [...w][0]?.toUpperCase() ?? '').join('') || '?';
/** The name is always written next to it, so screen readers skip the picture. */
export const Avatar = ({ who, size = '' }: { who: Face; size?: '' | 's' | 'l' | 'xl' }) => (
  <span className={`av ${who.kind === 'deleted' ? 'gone' : `c${who.color % 4}`} ${size}`} aria-hidden="true">{who.kind === 'deleted' ? <Icon n="user" s={20} /> : who.photo ? <img src={who.photo} alt="" loading="lazy" decoding="async" /> : initials(who.name)}</span>
);
export const Avatars = ({ people, max = 3 }: { people: Face[]; max?: number }) => (
  <span className="avs">
    {people.slice(0, max).map((p, i) => <Avatar key={i} who={p} size="s" />)}
    {people.length > max && <span className="av g s" aria-hidden="true">+{people.length - max}</span>}
  </span>
);

/* ---------- status ---------- */

export type Tone = 'owed' | 'owe' | 'pend' | 'disp' | 'paid' | 'info' | 'neu';
export const Chip = ({ tone, icon, children }: { tone: Tone; icon: IconName; children: ReactNode }) => (
  <span className={`chip ${tone}`}><Icon n={icon} />{children}</span>
);

export type BillState = 'active' | 'partly' | 'settled' | 'question' | 'deleted';
const STATUS: Record<string, [Tone, IconName, string]> = {
  'reply waiting': ['pend', 'clock', 'Waiting'],
  'reply accepted': ['owed', 'check-circle', 'Accepted'],
  'reply review': ['pend', 'refresh', 'Check again'],
  'payment pending': ['pend', 'clock', 'Pending'],
  'payment confirmed': ['paid', 'check-circle', 'Confirmed'],
  'payment rejected': ['owe', 'x-circle', 'Not received'],
  'payment cancelled': ['neu', 'x', 'Cancelled'],
  'bill active': ['info', 'receipt', 'Active'],
  'bill partly': ['pend', 'pie', 'Partly settled'],
  'bill settled': ['paid', 'check-circle', 'Settled'],
  'bill question': ['disp', 'alert-circle', 'Disputed'],
  'bill deleted': ['neu', 'trash', 'Deleted'],
};
/** Give it one of: a person's reply to a bill, a payment's status, or a bill's state. */
export function StatusChip(p: { reply: Reply | 'dispute' | 'question' } | { payment: PaymentStatus } | { bill: BillState }) {
  if ('reply' in p && p.reply === 'dispute') return <Chip tone="disp" icon="alert-circle">Disputed</Chip>;
  if ('reply' in p && p.reply === 'question') return <Chip tone="disp" icon="help">Question</Chip>;
  const [kind, value] = Object.entries(p)[0];
  const [tone, icon, words] = STATUS[`${kind} ${value}`];
  return <Chip tone={tone} icon={icon}>{words}</Chip>;
}
export const BillChip = ({ state }: { state: BillState }) => <StatusChip bill={state} />;

/** The true amount, at once. */
export const Amount = ({ v, exact, className = '' }: { v: Paise; exact?: boolean; className?: string }) => <span className={`num ${className}`}>{(exact ? rupeesExact : rupees)(v)}</span>;

/** Direction is always an arrow and words, never just a colour or a plus sign. */
export const Balance = ({ v, them = 'owes you', you = 'you owe' }: { v: Paise; them?: string; you?: string }) =>
  v === 0 ? (
    <Chip tone="paid" icon="check-circle">Settled up</Chip>
  ) : (
    <span className={`rr ${v > 0 ? 'tx-o' : 'tx-w'}`}>
      <b className="num">{rupees(v)}</b>
      <small><Icon n={v > 0 ? 'arrow-up-right' : 'arrow-down-left'} />{v > 0 ? them : you}</small>
    </span>
  );

/* ---------- messages ---------- */

export const Banner = ({ tone, icon, title, children, action }: { tone: Tone; icon: IconName; title: ReactNode; children?: ReactNode; action?: ReactNode }) => (
  <div className={`ban ${tone}`}><Icon n={icon} /><div><b>{title}</b>{children}</div>{action}</div>
);

/** Something is missing: say what, and offer the next step. `art` is a picture, `icon` a small tile. */
export const Empty = ({ art, icon, title, text, action }: { art?: IllName; icon?: IconName; title: string; text: ReactNode; action?: ReactNode }) => (
  <div className="empty">
    {art ? <Illo n={art} /> : icon && <span className="lead big"><Icon n={icon} /></span>}
    <h2 className="bl">{title}</h2>
    <p className="mu">{text}</p>
    {action}
  </div>
);

/** Loading failed. `error` may be the failed call's error, so its words are shown. */
export const ErrorState = ({ onRetry, title = 'Something went wrong', text, error, busy }: { onRetry?: () => void; title?: string; text?: string; error?: { message: string }; busy?: boolean }) => (
  <div className="empty" role="alert">
    <span className="lead big owe"><Icon n="alert-triangle" /></span>
    <h2 className="bl">{title}</h2>
    <p className="mu">{text ?? error?.message ?? "We couldn't load this. Your data is safe."}</p>
    {onRetry && <Btn kind="b3" size="md" icon="refresh" busy={busy} onClick={onRetry}>Try again</Btn>}
  </div>
);
/** Why a save failed, next to the button that tries again. */
export const Problem = ({ error }: { error?: { message: string } | string }) => (error ? <p className="prob" role="alert"><Icon n="alert-circle" />{typeof error === 'string' ? error : error.message}</p> : null);

/** Thin line above everything. Says nothing when all is well. `saving` is how many changes are being sent. */
export const OfflineBar = ({ online, saving = 0, stale }: { online: boolean; saving?: number | boolean; stale?: boolean }) => (
  <div role="status">
    {!online ? <div className="off"><Icon n="wifi-off" />{stale ? "You're offline. Showing saved balances" : "You're offline"}</div>
      : saving && stale ? <div className="off"><Icon n="refresh" />Sending your changes</div> : null}
  </div>
);

/* ---------- waiting ---------- */

const Line = ({ w, h = 12 }: { w: string; h?: number }) => <i className="sk" style={{ width: w, height: h }} />;
/** Grey shapes while something loads. `row` list lines, `card` one block, `text` a few lines, `page` a whole screen. */
export function Skeleton({ kind = 'row', n = 3 }: { kind?: 'row' | 'card' | 'text' | 'page'; n?: number }) {
  const rows = <div className="lst">{Array.from({ length: n }, (_, i) => <div key={i} className="li"><i className="sk" style={{ width: 40, height: 40, borderRadius: 20 }} /><span className="tx" style={{ gap: 8 }}><Line w="62%" /><Line w="36%" h={10} /></span></div>)}</div>;
  return (
    <div role="status" className="stack s4"><span className="sr">Loading</span>
      {kind === 'row' ? rows : kind === 'card' ? <i className="sk" style={{ height: 96, borderRadius: 24 }} /> : kind === 'text' ? Array.from({ length: n }, (_, i) => <Line key={i} w={['92%', '78%', '54%'][i % 3]} />)
        : <><Line w="46%" h={28} /><i className="sk" style={{ height: 148, borderRadius: 28 }} />{rows}</>}
    </div>
  );
}

/** Content slides up a little as it arrives. `i` is its place, so rows follow each other. */
export const Rise = ({ i = 0, children, className }: { i?: number; children: ReactNode; className?: string }) => (
  <m.div className={className} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: EASE, delay: Math.min(i, 8) * 0.045 }}>
    {children}
  </m.div>
);
