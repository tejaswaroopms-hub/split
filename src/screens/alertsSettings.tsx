import { useEffect, useRef, useState } from 'react';
import type { AlertKind } from '../../shared/api';
import { setMute } from '../data/actions';
import { useMe, usePeople, useQuery, useSave, useSnapshot } from '../data/hooks';
import { getPushToken, pushState, removePushToken, type PushState } from '../device/push';
import { Avatar, Banner, Bar, Btn, CheckRow, count, Empty, ErrorState, explain, Field, haptic, Icon, Problem, Search, Sheet, Skeleton, Switch, toast, type IconName } from '../ui/kit';
import { InstallSteps } from './parts/profile-install';
import { Section, quickMe } from './parts/profile-bits';

const KINDS: [AlertKind, IconName, string, string][] = [
  ['bills', 'receipt', 'New bills', 'When someone adds you to a bill or accepts yours'],
  ['edits', 'edit', 'Changes to bills', 'When your share or the total changes'],
  ['payments', 'handshake', 'Payments', 'To confirm, confirmed or not received'],
  ['disputes', 'message', 'Disputes and comments', 'Questions, answers and what people write'],
  ['groups', 'users', 'Groups and friends', 'Invites, new members and Simplify'],
];

export default function AlertsSettings() {
  const me = useMe();
  if (!me) return <><Bar title="Alerts" /><div className="pad"><Skeleton kind="page" /></div></>;
  const { push, quiet } = me.settings;
  return (
    <>
      <Bar title="Alerts" />
      <div className="pad stack s6" style={{ paddingBlock: '8px 40px' }}>
        <Phone />
        <Section title="What to alert me about" note="Everything is always in Activity, also when an alert is off. A new sign-in to your account always sends an alert.">
          {KINDS.map(([k, icon, label, note]) => <Switch key={k} icon={icon} label={label} note={note} on={push[k]} onChange={on => void quickMe({ settings: { push: { [k]: on } } })} />)}
        </Section>
        <Quiet quiet={quiet} />
        <Muted />
      </div>
    </>
  );
}

/* ---------- alerts on this phone ---------- */

function Phone() {
  const [state, setState] = useState<PushState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const look = () => void pushState().then(setState, () => setState('not-here'));
  useEffect(() => {
    look();
    // Back from the phone's settings, where alerts may have been allowed.
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  const turn = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await (on ? getPushToken() : removePushToken());
      haptic.success();
      toast(on ? 'Alerts are on for this phone' : 'Alerts are off for this phone', { icon: 'bell' });
    } catch (e) { haptic.error(); setError(explain(e)); }
    setBusy(false);
    look();
  };
  if (!state) return <Skeleton kind="card" />;
  if (state === 'on') return <div className="lst"><Switch icon="bell" label="Alerts on this phone" note="On. Each phone has its own switch" on disabled={busy} onChange={() => void turn(false)} /></div>;
  if (state === 'install-first') return <section className="card stack s4"><div className="row"><span className="lead"><Icon n="bell" /></span><span className="grow"><h2 className="t4">First add Split to your Home Screen</h2><p className="mu">iPhones only allow alerts from apps that are there.</p></span></div><InstallSteps apple /></section>;
  if (state === 'blocked') return <Banner tone="pend" icon="bell" title="Alerts are blocked for Split">Open your phone’s settings for this browser or for the Split app, choose Notifications, and allow them. Then come back here.</Banner>;
  if (state === 'not-here') return <Banner tone="info" icon="info" title="This browser cannot show alerts">You will still find everything in Activity.</Banner>;
  return (
    <section className="card stack s4">
      <div className="row"><span className="lead"><Icon n="bell" /></span><span className="grow"><h2 className="t4">Turn on phone alerts</h2><p className="mu">Know at once when a bill needs you. Your phone asks for permission next.</p></span></div>
      <Problem error={error} />
      <Btn wide icon="bell" busy={busy} onClick={() => void turn(true)}>Turn on alerts</Btn>
    </section>
  );
}

/* ---------- quiet hours ---------- */

const toTime = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
const toMinutes = (t: string) => (/^\d\d:\d\d/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
function Quiet({ quiet }: { quiet: { from: number; to: number } | null }) {
  const [from, setFrom] = useState(toTime(quiet?.from ?? 22 * 60));
  const [to, setTo] = useState(toTime(quiet?.to ?? 7 * 60));
  const [a, b] = [toMinutes(from), toMinutes(to)];
  const bad = a === null || b === null ? 'Choose both times' : a === b ? 'Choose two different times' : undefined;
  const on = !!quiet;
  // Saved a moment after the last change, because a time is chosen in parts.
  const kept = useRef(quiet);
  kept.current = quiet;
  useEffect(() => {
    if (!on || bad || (kept.current?.from === a && kept.current?.to === b)) return;
    const t = setTimeout(() => void quickMe({ settings: { quiet: { from: a!, to: b! } } }), 700);
    return () => clearTimeout(t);
  }, [from, to, on]);
  return (
    <Section title="Quiet hours" note="In these hours your phone stays silent. The updates wait for you in Activity. Only a new sign-in still sends an alert. Times are India time.">
      <Switch icon="moon" label="Quiet hours" note={on && !bad ? `Silent from ${from} to ${to}` : 'Off'} on={on} onChange={v => void quickMe({ settings: { quiet: v && !bad ? { from: a!, to: b! } : null } })} />
      {on && <div className="pair" style={{ padding: 16 }}>
        <Field label="From" error={bad}><span className="fld"><input type="time" value={from} onChange={e => setFrom(e.target.value)} /></span></Field>
        <Field label="Until"><span className="fld"><input type="time" value={to} onChange={e => setTo(e.target.value)} /></span></Field>
      </div>}
    </Section>
  );
}

/* ---------- muted people and groups ---------- */

interface Mute { kind: 'group' | 'person'; id: string }
function Muted() {
  const q = useQuery<{ mutes: Mute[] }>('/mutes');
  const snap = useSnapshot();
  const people = usePeople().filter(p => p.kind === 'user');
  const groups = snap?.groups.filter(g => !g.deleted) ?? [];
  const [open, setOpen] = useState(false);
  const [word, setWord] = useState('');
  const save = useSave(setMute);
  // Shown at once. The server's list follows.
  const [quick, setQuick] = useState<Record<string, boolean>>({});
  const muted = (id: string) => quick[id] ?? !!q.data?.mutes.some(m => m.id === id);
  const set = async (kind: Mute['kind'], id: string, on: boolean) => {
    setQuick(x => ({ ...x, [id]: on }));
    const ok = await save.run({ kind, id, on });
    if (!ok) haptic.error();
    await q.reload();
    setQuick(({ [id]: _, ...x }) => x);
  };
  const fits = (name: string) => name.toLowerCase().includes(word.trim().toLowerCase());
  const now = [...groups.filter(g => muted(g.id)).map(g => ({ kind: 'group' as const, id: g.id, name: g.name })), ...people.filter(p => muted(p.id)).map(p => ({ ...p, kind: 'person' as const }))];
  const row = (kind: Mute['kind'], x: { id: string; name: string }, lead: React.ReactNode) => <CheckRow key={x.id} lead={lead} label={x.name} on={muted(x.id)} onChange={on => { /* One at a time. Not switched off meanwhile, or the place on the page is lost. */ if (!save.busy) void set(kind, x.id, on); }} />;
  const tile = <span className="lead"><Icon n="users" /></span>;
  return (
    <>
      <Section title="Muted" note="No alerts from them on your phone. They are not told, and their updates stay in Activity."
        instead={!q.data && (q.loading ? <Skeleton n={1} /> : <ErrorState error={q.error} onRetry={() => void q.reload()} />)}>
            {now.map(x => <div key={x.id} className="li">{x.kind === 'group' ? tile : <Avatar who={people.find(p => p.id === x.id)!} />}<span className="tx"><b className="cut">{x.name}</b><small>{x.kind === 'group' ? 'Group' : 'Person'}</small></span><Btn kind="b3" size="sm" disabled={save.busy} label={`Unmute ${x.name}`} onClick={() => void set(x.kind, x.id, false)}>Unmute</Btn></div>)}
            <button type="button" className="li" onClick={() => { haptic.tap(); setWord(''); setOpen(true); }}><span className="lead"><Icon n="plus" /></span><span className="tx"><b>Mute a group or a person</b><small>{now.length ? `${count(now.length, 'muted', 'muted')} now` : 'Nobody is muted'}</small></span><Icon n="chevron" s={18} /></button>
      </Section>
      <Problem error={save.error} />
      <Sheet open={open} title="Mute" onClose={() => setOpen(false)}>
        <div className="stack">
          {groups.length + people.length > 8 && <Search value={word} onChange={setWord} placeholder="Search groups and people" />}
          <Problem error={save.error} />
          {!groups.length && !people.length ? <Empty icon="bell" title="Nobody to mute yet" text="Groups and friends who use Split are listed here." />
            : <div className="lst">{groups.filter(g => fits(g.name)).map(g => row('group', g, tile))}{people.filter(p => fits(p.name)).map(p => row('person', p, <Avatar who={p} />))}</div>}
          <Btn kind="b3" wide onClick={() => setOpen(false)}>Done</Btn>
        </div>
      </Sheet>
    </>
  );
}
