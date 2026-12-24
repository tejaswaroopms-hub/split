import { useMemo, useState } from 'react';
import type { Group, Person, Snapshot } from '../../../shared/api';
import { rupees } from '../../../shared/money/format';
import { balancesWith, scopeNets } from '../../../shared/money/ledger';
import { addMembers, archiveGroup, deleteGroup, leaveGroup, makeOwner, removeMember } from '../../data/actions';
import { useSave } from '../../data/hooks';
import { go } from '../../nav';
import { ActionRow, Avatar, Btn, CheckRow, Chip, count, Dialog, haptic, Icon, Problem, Sheet, toast } from '../../ui/kit';
import { AddFriendSheet, bookIn, bookOf, InviteSheet, isHere, useStep, useWho, whyStuck } from './groups-bits';

/** The Members tab of a group, and its menu: everything that decides who is in it. */

const Reasons = ({ list }: { list: string[] }) => <ul className="stack s2">{list.map(r => <li key={r} className="row s2" style={{ alignItems: 'flex-start' }}><Icon n="info" s={20} /><span className="grow num">{r}</span></li>)}</ul>;
const settleHere = (person: string, g: Group) => go(`/settle?person=${person}&scope=${g.id}`);

export function Members({ s, g, owner }: { s: Snapshot; g: Group; owner: boolean }) {
  const { me, face, name } = useWho();
  const nets = useMemo(() => scopeNets(bookIn(g), g.id), [g]);
  const [who, setWho] = useState('');
  const [sheet, setSheet] = useState<'' | 'add' | 'link'>('');
  const [invite, setInvite] = useState<Person>();
  const [ask, setAsk] = useState<{ kind: 'owner' | 'remove'; id: string }>();
  const step = { owner: useStep(makeOwner), remove: useStep(removeMember) };
  const stands = (id: string) => { const v = nets[id] ?? 0; return v === 0 ? 'Settled up' : `${id === me ? (v > 0 ? 'You get back' : 'You owe') : v > 0 ? 'Gets back' : 'Owes'} ${rupees(v)}`; };
  const row = (m: Group['members'][number]) => {
    const v = nets[m.id] ?? 0;
    return (
      <button key={m.id} type="button" className="li" onClick={() => setWho(m.id)}>
        <Avatar who={face(m.id)} />
        <span className="tx"><b className="cut">{name(m.id)}</b><small className={`num ${v > 0 ? 'tx-o' : v < 0 ? 'tx-w' : ''}`}>{stands(m.id)}</small>
          <span className="row wrap" style={{ gap: 4 }}>
            {m.id === g.ownerId && <Chip tone="paid" icon="star">Owner</Chip>}
            {m.status === 'active' ? <Chip tone="owed" icon="check-circle">Active</Chip> : m.status === 'invited' ? <Chip tone="pend" icon="clock">Invited</Chip> : <Chip tone="neu" icon="log-out">{m.status === 'left' ? 'Left' : 'Removed'}</Chip>}
          </span>
        </span>
        <Icon n="chevron" s={18} />
      </button>
    );
  };
  const here = g.members.filter(isHere);
  const gone = g.members.filter(m => !isHere(m));
  const seen = g.members.find(m => m.id === who);
  const p = who ? face(who) : undefined;
  const usable = !g.archived && !g.deleted;
  const canInvite = !!p?.mine && p.kind === 'guest' && !!seen && isHere(seen) && usable;
  const stuck = ask?.kind === 'remove' ? whyStuck(s, g, ask.id) : [];
  const does = async () => {
    if (!ask) return;
    await step[ask.kind]({ groupId: g.id, personId: ask.id });
    haptic.success();
    toast(ask.kind === 'owner' ? `${name(ask.id)} is the owner now` : `${name(ask.id)} was removed`, { icon: 'check-circle' });
  };
  return (
    <div className="stack s4">
      <h2 className="sr">Members</h2>
      <div className="lst">{here.map(row)}</div>
      {owner && usable && <div className="stack s2"><Btn kind="b3" size="md" wide icon="user-plus" onClick={() => setSheet('add')}>Add people</Btn><Btn kind="b3" size="md" wide icon="link" onClick={() => setSheet('link')}>Invite with a link</Btn></div>}
      {!owner && <p className="mu ctr">Only {name(g.ownerId)} can add or remove people.</p>}
      {gone.length > 0 && <section className="stack s2"><h2 className="t4">No longer in the group</h2><div className="lst">{gone.map(row)}</div></section>}

      <Sheet open={!!who} title={who ? name(who) : ''} onClose={() => setWho('')}>
        {p && seen && <div>
          <p className="lede num" style={{ marginBottom: 8 }}>{stands(who)} in {g.name}.{p.kind === 'guest' ? ' Added by name, no account yet.' : seen.status === 'invited' ? ' Has not joined from their phone yet.' : ''}</p>
          {who === me && <p className="mu">To leave the group, use More at the top.</p>}
          {who !== me && <ActionRow icon="wallet" label="Open your page with them" note="Everything between you two" onClick={() => go('/person/' + who)} />}
          {canInvite && <ActionRow icon="share" label={`Invite ${p.name}`} note="They get a link to join and see their bills" onClick={() => { setWho(''); setInvite(p); }} />}
          {p.kind === 'guest' && !p.mine && isHere(seen) && <p className="mu" style={{ paddingBlock: 8 }}>Only the person who added {p.name} can invite them.</p>}
          {owner && usable && who !== me && isHere(seen) && <>
            <ActionRow icon="star" label="Make owner" note={seen.status === 'active' && p.kind === 'user' ? 'They look after the group instead of you' : 'They have to join from their own phone first'} disabled={seen.status !== 'active' || p.kind !== 'user'} onClick={() => { setWho(''); setAsk({ kind: 'owner', id: who }); }} />
            <ActionRow icon="x-circle" danger label="Remove from the group" note="Old bills stay" onClick={() => { setWho(''); setAsk({ kind: 'remove', id: who }); }} />
          </>}
        </div>}
      </Sheet>
      <Sheet open={stuck.length > 0} title={ask ? `${name(ask.id)} cannot be removed yet` : ''} onClose={() => setAsk(undefined)}>
        <div className="stack s4"><Reasons list={stuck} /><p className="mu">Settle this first, so no debt is left behind.</p><Btn kind="b3" wide onClick={() => setAsk(undefined)}>Close</Btn></div>
      </Sheet>
      <Dialog open={!!ask && !stuck.length} danger={ask?.kind === 'remove'} title={ask ? (ask.kind === 'owner' ? `Make ${name(ask.id)} the owner?` : `Remove ${name(ask.id)}?`) : ''}
        text={ask?.kind === 'owner' ? 'They can then add people, change the group and delete it. You stay a member.' : 'They no longer see the group. Bills they are on stay with them.'}
        yes={ask?.kind === 'owner' ? 'Make owner' : 'Remove'} onYes={does} onClose={() => setAsk(undefined)} />
      <Sheet open={sheet === 'add'} title="Add people" onClose={() => setSheet('')}><AddPeople s={s} g={g} onDone={() => setSheet('')} /></Sheet>
      <InviteSheet open={sheet === 'link'} group={g} onClose={() => setSheet('')} />
      <InviteSheet open={!!invite} person={invite} group={g} onClose={() => setInvite(undefined)} />
    </div>
  );
}

function AddPeople({ s, g, onDone }: { s: Snapshot; g: Group; onDone: () => void }) {
  const [on, setOn] = useState<string[]>([]);
  const [fresh, setFresh] = useState(false);
  const save = useSave(addMembers);
  const inside = new Set(g.members.filter(isHere).map(m => m.id));
  const free = s.people.filter(p => p.kind !== 'deleted' && !p.blocked && !inside.has(p.id));
  const add = async () => {
    if (await save.run({ groupId: g.id, people: on })) { haptic.success(); toast(`${count(on.length, 'person', 'people')} added`, { icon: 'check-circle' }); onDone(); } else haptic.error();
  };
  return (
    <div className="stack s4">
      {free.length > 0 ? <div className="lst">{free.map(p => <CheckRow key={p.id} lead={<Avatar who={p} />} label={p.name} note={p.kind === 'user' ? 'On Split' : 'Added by name'} on={on.includes(p.id)} onChange={yes => setOn(yes ? [...on, p.id] : on.filter(x => x !== p.id))} />)}</div> : <p className="lede">Everyone you know on Split is already here.</p>}
      <Btn kind="b3" wide icon="user-plus" onClick={() => setFresh(true)}>Add someone new</Btn>
      <Problem error={save.error} />
      <Btn wide disabled={!on.length} busy={save.busy} onClick={() => void add()}>{on.length ? `Add ${count(on.length, 'person', 'people')}` : 'Choose who to add'}</Btn>
      <AddFriendSheet open={fresh} onClose={() => setFresh(false)} onAdded={p => setOn(x => [...x, p.id])} />
    </div>
  );
}

export type MenuOpen = '' | 'menu' | 'leave' | 'delete' | 'archive';
/** Every step that cannot work yet says why before it is tried. */
export function GroupMenu({ s, g, owner, open, setOpen, onMembers }: { s: Snapshot; g: Group; owner: boolean; open: MenuOpen; setOpen: (o: MenuOpen) => void; onMembers: () => void }) {
  const { me } = useWho();
  const leave = useStep(leaveGroup);
  const remove = useStep(deleteGroup);
  const archive = useStep(archiveGroup);
  const stuck = whyStuck(s, g, me);
  const first = Object.entries(balancesWith(bookOf(s), me, g.id)).find(([, v]) => v !== 0)?.[0];
  const locked = g.owes.length > 0;
  const close = () => setOpen('');
  const done = (text: string) => { haptic.success(); toast(text, { icon: 'check-circle' }); };
  return (
    <>
      <Sheet open={open === 'menu'} title={g.name} onClose={close}>
        {owner && !g.deleted && <>
          <ActionRow icon="edit" label="Edit group" note="Name, type and description" onClick={() => go(`/group/${g.id}/edit`)} />
          {!g.archived && <ActionRow icon="archive" label="Archive group" note="Puts it away. Balances stay as they are" onClick={() => setOpen('archive')} />}
        </>}
        {!g.deleted && <ActionRow icon="log-out" label="Leave group" note={stuck.length ? 'Not yet: ' + stuck[0] : 'Your old bills stay'} onClick={() => setOpen('leave')} />}
        {owner && !g.deleted && <ActionRow icon="trash" danger label="Delete group" note={locked ? 'Not yet: some people still owe money here' : 'You can restore it later'} onClick={() => setOpen('delete')} />}
        {g.deleted && <p className="lede">{owner ? 'Restore the group to change it.' : 'Only the owner can restore this group.'}</p>}
      </Sheet>

      <Sheet open={open === 'leave' && stuck.length > 0} title="You cannot leave yet" onClose={close}>
        <div className="stack s4">
          <Reasons list={stuck} />
          <p className="mu">You can leave once this is sorted out, so no debt is left behind.</p>
          {first ? <Btn wide icon="handshake" onClick={() => settleHere(first, g)}>Settle up</Btn> : owner ? <Btn wide icon="star" onClick={onMembers}>Choose a new owner</Btn> : <Btn kind="b3" wide onClick={close}>Close</Btn>}
        </div>
      </Sheet>
      <Dialog open={open === 'leave' && !stuck.length} danger title={`Leave ${g.name}?`} text="You no longer see this group. Bills you are on stay with you." yes="Leave" no="Stay" onClose={close}
        onYes={async () => { await leave({ groupId: g.id }); done('You left the group'); go('/splits', { replace: true }); }} />

      <Sheet open={open === 'delete' && locked} title="This group cannot be deleted yet" onClose={close}>
        <div className="stack s4"><Reasons list={[`${count(g.owes.length, 'balance is', 'balances are')} still open between members.`]} /><p className="mu">Settle every balance first. To put the group away now, archive it.</p><Btn kind="b3" wide icon="split" onClick={() => go(`/group/${g.id}/simplify`)}>See who owes whom</Btn></div>
      </Sheet>
      <Dialog open={open === 'delete' && !locked} danger title={`Delete ${g.name}?`} text={`${g.billCount ? `Its ${count(g.billCount, 'bill')} and history are kept. ` : ''}It goes away for everyone. You can restore it from Splits.`} yes="Delete" no="Keep" onClose={close}
        onYes={async () => { await remove({ groupId: g.id }); done('Group deleted'); go('/splits', { replace: true }); }} />
      <Dialog open={open === 'archive'} title={`Archive ${g.name}?`} text="It moves to Archived for everyone. Balances still count, and you can bring it back." yes="Archive" onClose={close}
        onYes={async () => { await archive({ groupId: g.id }); done('Group archived'); }} />
    </>
  );
}
