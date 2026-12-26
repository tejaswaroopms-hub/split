import { useState } from 'react';
import type { Group, GroupType, Snapshot } from '../../shared/api';
import { createGroup, editGroup } from '../data/actions';
import { useSave, useSnapshot } from '../data/hooks';
import { back, currentRoute, go, type ScreenProps } from '../nav';
import { GROUP_TYPES } from '../ui/categories';
import { Avatar, Bar, Btn, CheckRow, ConflictSheet, Empty, FormHead, haptic, Problem, Search, Skeleton, TextField, Tiles, toast } from '../ui/kit';
import { AddFriendSheet, Missing, typeName } from './parts/groups-bits';

export default function GroupForm({ id }: ScreenProps) {
  const s = useSnapshot();
  const g = s?.groups.find(x => x.id === id);
  if (!s) return <><Bar title="Group" /><div className="pad"><Skeleton kind="page" /></div></>;
  if (id && !g) return <><Bar title="Edit group" /><Missing title="Group not found" text="You may have left it, or the link is old." /></>;
  if (g && g.ownerId !== s.me.personId) return <><Bar title="Edit group" /><div className="pad"><Empty icon="lock" title="Only the owner can change this group" text="Ask them to change the name or type." action={<Btn kind="b3" size="md" onClick={() => back('/group/' + id)}>Go back</Btn>} /></div></>;
  return <Form s={s} g={g} />;
}

interface Details { name: string; type: GroupType; about: string }
const details = (g: Group): Details => ({ name: g.name, type: g.type, about: g.about ?? '' });
const MAX = 50;

function Form({ s, g }: { s: Snapshot; g?: Group }) {
  const [query] = useState(() => currentRoute().query);
  const [f, setF] = useState<Details>(g ? details(g) : { name: '', type: 'travel', about: '' });
  const [people, setPeople] = useState<string[]>(() => query.getAll('person'));
  // The version that was on screen when editing began, so someone else's change is noticed.
  const [version, setVersion] = useState(g?.version ?? 0);
  const [adding, setAdding] = useState(false);
  const [find, setFind] = useState('');
  const make = useSave(createGroup);
  const edit = useSave(editGroup);
  const save = g ? edit : make;
  const set = (x: Partial<Details>) => setF({ ...f, ...x });
  const known = s.people.filter(p => p.kind !== 'deleted' && !p.blocked).sort((a, b) => Number(!!b.friend) - Number(!!a.friend) || a.name.localeCompare(b.name));
  const shown = known.filter(p => p.name.toLowerCase().includes(find.trim().toLowerCase()));
  const chosen = people.filter(id => known.some(p => p.id === id));
  const full = chosen.length >= MAX - 1;
  const missing = [!f.name.trim() && 'a name', !g && !chosen.length && 'at least one other person'].filter(Boolean).join(' and ');
  const latest = g && edit.error?.code === 'conflict' ? (edit.error.latest as Group | undefined) : undefined;

  const send = async (v = version) => {
    if (missing) return;
    const about = f.about.trim();
    if (!g) {
      const done = await make.run({ name: f.name.trim(), type: f.type, about: about || undefined, memberIds: chosen });
      if (!done) return haptic.error();
      haptic.success();
      toast('Group created', { icon: 'check-circle' });
      return go((query.get('then') === 'add' ? '/add?group=' : '/group/') + done.group.id, { replace: true });
    }
    if (!(await edit.run({ id: g.id, version: v, name: f.name.trim(), type: f.type, about }))) return haptic.error();
    haptic.success();
    toast('Changes saved', { icon: 'check-circle' });
    back('/group/' + g.id);
  };

  return (
    <>
    <form style={{ display: 'contents' }} noValidate onSubmit={e => { e.preventDefault(); void send(); }}>
      <FormHead icon="users" title={g ? 'Edit group' : 'New group'} text={g ? 'Everyone sees the change' : 'Share bills with the same people'} onClose={() => back(g ? '/group/' + g.id : '/splits')} />
      <div className="pad stack s6" style={{ paddingBlock: '4px 12px' }}>
        <TextField label="Group name" value={f.name} onChange={name => set({ name })} maxLength={60} autoComplete="off" placeholder="Goa trip" />
        <div className="stack s2"><span className="lb" style={{ margin: 0 }}>Type</span><Tiles cols={3} label="Type" value={f.type} onPick={t => set({ type: t as GroupType })} items={GROUP_TYPES.map(t => ({ id: t.id, label: typeName(t.id), d3: t.d3 }))} /></div>
        <TextField label="Description (optional)" value={f.about} onChange={about => set({ about })} maxLength={200} autoComplete="off" placeholder="Four days in December" />
        {g ? <Btn kind="b3" size="md" icon="users" onClick={() => go(`/group/${g.id}?tab=members`)}>Add or remove people</Btn> : (
          <section className="stack s2">
            <div className="row between"><h2 className="t4">Members</h2><span className="mu num" role="status">{chosen.length ? `You and ${chosen.length} more` : 'Only you so far'}</span></div>
            {known.length > 8 && <Search value={find} onChange={setFind} placeholder="Find a friend" />}
            {shown.length > 0 && <div className="lst">{shown.map(p => <CheckRow key={p.id} lead={<Avatar who={p} />} label={p.name} note={p.kind === 'user' ? 'On Split' : 'Added by name'} on={chosen.includes(p.id)} disabled={full && !chosen.includes(p.id)} onChange={yes => setPeople(yes ? [...chosen, p.id] : chosen.filter(x => x !== p.id))} />)}</div>}
            {!shown.length && known.length > 0 && <p className="mu ctr" style={{ padding: 12 }}>Nobody by that name.</p>}
            {!known.length && <p className="lede">Add the people you share with. They do not need the app.</p>}
            {full && <p className="mu">Up to {MAX} people fit in a group.</p>}
            <Btn kind="b3" size="md" wide icon="user-plus" onClick={() => setAdding(true)}>Add someone new</Btn>
          </section>
        )}
      </div>
      <div className="foot stick">
        {!latest && <Problem error={save.error} />}
        {missing && <p className="mu ctr" role="status">Still needed: {missing}</p>}
        <Btn type="submit" wide disabled={!!missing} busy={save.busy}>{g ? 'Save changes' : 'Create group'}</Btn>
      </div>
    </form>
      {/* Outside the form, or saving a friend would also save the group. */}
      <AddFriendSheet open={adding} onClose={() => setAdding(false)} onAdded={p => { setPeople(x => [...x, p.id]); setFind(''); }} />
      {g && <ConflictSheet<Details> open={!!latest} mine={f} latest={latest ? details(latest) : f} busy={edit.busy} onClose={edit.clear}
        fields={[{ label: 'Name', show: x => x.name }, { label: 'Type', show: x => typeName(x.type) }, { label: 'Description', show: x => x.about }]}
        onKeepMine={() => { if (latest) { setVersion(latest.version); void send(latest.version); } }}
        onUseLatest={() => { if (latest) { setF(details(latest)); setVersion(latest.version); edit.clear(); } }} />}
    </>
  );
}
