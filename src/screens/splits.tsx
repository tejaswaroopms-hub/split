import { useMemo, useState, type ReactNode } from 'react';
import type { Group, Snapshot } from '../../shared/api';
import { rupees } from '../../shared/money/format';
import { balancesWith, scopeNets, totals } from '../../shared/money/ledger';
import { restoreGroup } from '../data/actions';
import { useSave, useSnapshot } from '../data/hooks';
import { go, type ScreenProps } from '../nav';
import { groupType } from '../ui/categories';
import { Btn, Chip, count, Empty, haptic, Icon, Problem, Rise, Segmented, Skeleton, SwipeRow, toast } from '../ui/kit';
import { AddFriendSheet, bookOf, GroupRow, InviteSheet, isHere, keepTab, PersonRow } from './parts/groups-bits';

export default function Splits({ query }: ScreenProps) {
  const s = useSnapshot();
  if (!s) return <div className="pad" style={{ paddingTop: 24 }}><Skeleton kind="page" /></div>;
  return <SplitsOf s={s} query={query} />;
}

function SplitsOf({ s, query }: { s: Snapshot; query: URLSearchParams }) {
  const [tab, setTab] = useState<'groups' | 'people'>(query.get('tab') === 'people' ? 'people' : 'groups');
  const [sheet, setSheet] = useState<'' | 'add' | 'invite'>(query.has('add') ? 'add' : '');
  const change = (t: typeof tab) => { setTab(t); keepTab(t === 'people' ? '/splits?tab=people' : '/splits'); };
  return (
    <div className="pad stack s6" style={{ paddingTop: 12 }}>
      <div className="row between"><h1 className="t1">Splits</h1>{tab === 'groups' ? <Btn size="sm" icon="plus" onClick={() => go('/new-group')}>New group</Btn> : <Btn size="sm" icon="user-plus" onClick={() => setSheet('add')}>Add friend</Btn>}</div>
      <Segmented id="splits" label="Show" value={tab} onChange={change} options={[['groups', 'Groups'], ['people', 'People']]} />
      {tab === 'groups' ? <Groups s={s} /> : <People s={s} onAdd={() => setSheet('add')} onInvite={() => setSheet('invite')} />}
      <AddFriendSheet open={sheet === 'add'} onClose={() => setSheet('')} more={
        <div className="stack s2"><Btn kind="b3" wide icon="users" onClick={() => go('/contacts')}>Find in Google contacts</Btn><Btn kind="b3" wide icon="link" onClick={() => setSheet('invite')}>Invite with a link</Btn></div>
      } />
      <InviteSheet open={sheet === 'invite'} onClose={() => setSheet('')} />
    </div>
  );
}

function Groups({ s }: { s: Snapshot }) {
  const me = s.me.personId;
  const book = useMemo(() => bookOf(s), [s]);
  const list = (gs: Group[]) => <div className="lst">{gs.map(g => <GroupRow key={g.id} g={g} v={scopeNets(book, g.id)[me] ?? 0} />)}</div>;
  const asked = (g: Group) => g.members.some(m => m.id === me && m.status === 'invited');
  const live = s.groups.filter(g => !g.archived && !g.deleted);
  const [invites, joined] = [live.filter(asked), live.filter(g => !asked(g))];
  const archived = s.groups.filter(g => g.archived && !g.deleted);
  const deleted = s.groups.filter(g => g.deleted);
  return (
    <Rise className="stack s4">
      {invites.length > 0 && <section className="stack s2"><h2 className="t4">Waiting for you to join</h2>{list(invites)}</section>}
      {joined.length > 0 && <section>{invites.length > 0 ? <h2 className="t4" style={{ marginBottom: 8 }}>Your groups</h2> : <h2 className="sr">Your groups</h2>}{list(joined)}</section>}
      {!live.length && <Empty art="people" title={s.groups.length ? 'No groups in use' : 'Split with a group'} text="For trips, flats and office lunches. Add people once, then split every bill between them." action={<Btn kind="b3" size="md" icon="plus" onClick={() => go('/new-group')}>Make a group</Btn>} />}
      {archived.length > 0 && <More icon="archive" title={`Archived (${archived.length})`}>{list(archived)}</More>}
      {deleted.length > 0 && <More icon="trash" title={`Deleted (${deleted.length})`}><div className="lst">{deleted.map(g => <Deleted key={g.id} g={g} mine={g.ownerId === me} />)}</div></More>}
    </Rise>
  );
}
function More({ icon, title, children }: { icon: 'archive' | 'trash'; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <section className="stack s2"><h2><button type="button" className="lk" aria-expanded={open} onClick={() => { haptic.tap(); setOpen(!open); }}><Icon n={icon} s={18} />{title}<Icon n={open ? 'chevron-up' : 'chevron-down'} s={18} /></button></h2>{open && children}</section>;
}
function Deleted({ g, mine }: { g: Group; mine: boolean }) {
  const save = useSave(restoreGroup);
  const restore = async () => { if (await save.run({ groupId: g.id })) { haptic.success(); toast('Group restored', { icon: 'check-circle' }); } else haptic.error(); };
  return (
    <div className="li" style={{ flexWrap: 'wrap', paddingRight: 8 }}>
      <button type="button" className="row grow" style={{ minHeight: 48 }} onClick={() => go('/group/' + g.id)}><span className="lead"><Icon n={groupType(g.type).icon} /></span><span className="tx"><b className="cut">{g.name}</b><small>{mine ? 'Its bills are kept' : 'Only the owner can restore it'}</small></span></button>
      {mine && <Btn kind="b3" size="sm" busy={save.busy} label={`Restore ${g.name}`} onClick={() => void restore()}>Restore</Btn>}
      {save.error && <Problem error={save.error} />}
    </div>
  );
}

function People({ s, onAdd, onInvite }: { s: Snapshot; onAdd: () => void; onInvite: () => void }) {
  const { t, people } = useMemo(() => {
    const book = bookOf(s);
    const with_ = balancesWith(book, s.me.personId);
    // Largest balance first, then by name. Blocked people go last. Deleted accounts show only while money is open.
    const people = s.people.filter(p => p.kind !== 'deleted' || with_[p.id]).map(p => ({ p, v: with_[p.id] ?? 0 }))
      .sort((a, b) => Number(!!a.p.blocked) - Number(!!b.p.blocked) || Math.abs(b.v) - Math.abs(a.v) || a.p.name.localeCompare(b.p.name));
    return { t: totals(book, s.me.personId), people };
  }, [s]);
  const note = (id: string) => count(s.groups.filter(g => !g.deleted && g.members.some(m => m.id === id && isHere(m))).length, 'group');
  if (!people.length) return <Empty art="people" title="Nobody here yet" text="Add friends by name. They do not need the app to be on a bill." action={<Btn kind="b3" size="md" icon="user-plus" onClick={onAdd}>Add a friend</Btn>} />;
  return (
    <Rise className="stack s4">
      <h2 className="sr">People</h2>
      {(t.owed > 0 || t.owe > 0) && <div className="row s2 wrap"><Chip tone="owed" icon="arrow-up-right"><span className="num">You are owed {rupees(t.owed)}</span></Chip><Chip tone="owe" icon="arrow-down-left"><span className="num">You owe {rupees(t.owe)}</span></Chip></div>}
      <div className="lst">{people.map(({ p, v }) => {
        const row = <PersonRow key={p.id} p={p} v={v} note={p.blocked ? 'Blocked' : p.kind === 'deleted' ? 'Account deleted' : `${p.kind === 'user' ? 'On Split' : 'Added by name'} · ${note(p.id)}`} />;
        const actions = [...(v ? [{ label: 'Settle', icon: 'wallet' as const, onClick: () => go('/settle?person=' + p.id) }] : []), ...(p.kind !== 'deleted' && !p.blocked ? [{ label: 'Add bill', icon: 'plus' as const, onClick: () => go('/add?person=' + p.id) }] : [])];
        return actions.length ? <SwipeRow key={p.id} name={p.name} actions={actions}>{row}</SwipeRow> : row;
      })}</div>
      <div className="stack s2"><Btn kind="b3" size="md" wide icon="users" onClick={() => go('/contacts')}>Find in Google contacts</Btn><Btn kind="b3" size="md" wide icon="link" onClick={onInvite}>Invite with a link</Btn></div>
    </Rise>
  );
}
