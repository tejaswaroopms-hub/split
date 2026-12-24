import { useRef, useState } from 'react';
import type { Group } from '../../../shared/api';
import { addMembers, addPerson } from '../../data/actions';
import { useMe, usePeople, useSave, useSnapshot, useSync } from '../../data/hooks';
import { Btn, CheckRow, count, Empty, Icon, Problem, Search, Sheet } from '../../ui/kit';
import { Face, useNames } from './bills-bits';
import { membersOf } from './bills-form';

/** Everyone who may be on this bill, without you. Recent ones come first in a direct bill. */
export function usePool(group: Group | undefined, direct: boolean, on: string[]): string[] {
  const people = usePeople();
  const s = useSnapshot();
  const me = s?.me.personId;
  if (!direct) return [...new Set([...membersOf(group), ...on])].filter(p => p !== me);
  const recent = s?.recentBills.flatMap(b => [...b.participants, ...b.payers.map(p => p.id)]) ?? [];
  const rank = new Map([...new Set(recent)].map((id, i) => [id, i]));
  const known = people.filter(p => p.kind !== 'deleted' && !p.blocked).sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999) || Number(!!b.friend) - Number(!!a.friend));
  return [...new Set([...known.map(p => p.id), ...on])].filter(p => p !== me);
}

interface Props { open: boolean; title: string; note?: string; /** Everyone to choose from. */ pool: string[]; value: string[]; onChange: (ids: string[]) => void; group?: Group; one?: boolean; onClose: () => void }
/** Choose people from a list, or add someone new by name without leaving the bill. */
export const PeopleSheet = (p: Props) => <Sheet open={p.open} title={p.title} onClose={p.onClose}><Body {...p} /></Sheet>;

function Body({ note, pool, value, onChange, group, one, onClose }: Props) {
  const n = useNames();
  const me = useMe();
  const { online } = useSync();
  const [q, setQ] = useState('');
  const [made, setMade] = useState<string[]>([]);
  // A group bill can only have members on it, and only the owner may add one.
  const mayAdd = !group || group.ownerId === n.me;
  const people = usePeople();
  /** Added, but not in the group yet. Trying again must not add a second one. */
  const half = useRef<{ text: string; id: string } | null>(null);
  const create = useSave(async (i: { name: string }, t) => (await addPerson(i, t)).person.id);
  const join = useSave(addMembers);
  const text = q.trim().replace(/\s+/g, ' ');
  const all = [...new Set([...pool, ...made])];
  const real = (id: string) => (id === n.me ? me?.name ?? '' : n.name(id));
  const list = all.filter(id => `${real(id)} ${n.name(id)}`.toLowerCase().includes(text.toLowerCase()));
  // Friends the owner can bring into the group with one tap.
  const outside = group && mayAdd && text ? people.filter(p => p.kind !== 'deleted' && !p.blocked && !all.includes(p.id) && p.name.toLowerCase().includes(text.toLowerCase())).slice(0, 5) : [];
  const same = [...all.map(real), ...outside.map(p => p.name)].some(x => x.toLowerCase() === text.toLowerCase());
  const pick = (id: string) => {
    if (one) { onChange([id]); return onClose(); }
    onChange(value.includes(id) ? value.filter(x => x !== id) : [...value, id]);
  };
  const add = async (known?: string) => {
    const id = known ?? (half.current?.text === text ? half.current.id : await create.run({ name: text }));
    if (!id) return;
    if (!known) half.current = { text, id };
    if (group && !(await join.run({ groupId: group.id, people: [id] }))) return;
    setMade(m => [...m, id]);
    setQ('');
    pick(id);
  };
  const everyone = !one && group && all.every(id => value.includes(id));
  return (
    <div className="stack s4">
      {note && <p className="lede">{note}</p>}
      <Search value={q} onChange={v => { setQ(v); create.clear(); join.clear(); }} placeholder={mayAdd ? 'Find or add a name' : 'Find a name'} />
      <Problem error={create.error ?? join.error} />
      {text && !same && mayAdd && (
        <button type="button" className="att" disabled={create.busy || join.busy || !online} onClick={() => void add()}>
          <Icon n="user-plus" /><span className="grow"><b style={{ color: 'var(--text)', fontWeight: 600, overflowWrap: 'anywhere' }}>Add “{text}”</b><br />{!online ? 'Adding someone new needs a connection' : group ? `A new person in ${group.name}` : 'They do not need the app'}</span>{(create.busy || join.busy) && <i className="spin" />}
        </button>
      )}
      {outside.length > 0 && (
        <div className="stack s2"><h3 className="lb" style={{ margin: 0 }}>Not in {group!.name} yet</h3><div className="lst">{outside.map(p => (
          <button key={p.id} type="button" className="li" disabled={join.busy || !online} onClick={() => void add(p.id)}><Face id={p.id} /><span className="tx"><b className="cut">{p.name}</b><small>Add to the group and this bill</small></span><Icon n="plus" /></button>
        ))}</div></div>
      )}
      {!one && !!group && !text && all.length > 2 && <Btn kind="b3" size="md" onClick={() => onChange(everyone ? [] : all)}>{everyone ? 'Clear all' : `Choose all ${all.length}`}</Btn>}
      {list.length > 0 ? (
        <div className="lst">{list.map(id => one
          ? <button key={id} type="button" className="li" aria-pressed={value.includes(id)} onClick={() => pick(id)}><Face id={id} /><span className="tx"><b className="cut">{n.name(id)}</b></span>{value.includes(id) && <Icon n="check" />}</button>
          : <CheckRow key={id} lead={<Face id={id} />} label={n.name(id)} note={n.of(id).kind === 'guest' ? 'Not on Split' : undefined} on={value.includes(id)} onChange={() => pick(id)} />)}</div>
      ) : !text && <Empty icon="user-plus" title="Nobody here yet" text="Type a name above to add your first friend." />}
      {text && !list.length && !mayAdd && <p className="mu ctr">Nobody with this name is in the group. Only the group owner can add people.</p>}
      {!one && <Btn wide onClick={onClose}>{value.length ? `Done, ${count(value.length, 'person', 'people')}` : 'Done'}</Btn>}
    </div>
  );
}
