import { useEffect, useState } from 'react';
import { DIRECT } from '../../../shared/money/types';
import { rupees } from '../../../shared/money/format';
import type { Me, Snapshot } from '../../../shared/api';
import { deleteAccount, updateMe } from '../../data/actions';
import { useSave } from '../../data/hooks';
import { unsentBills } from '../../device/google';
import { Banner, Btn, count, haptic, Icon, PhotoPicker, Problem, TextField, toast, upiProblem, type IconName } from '../../ui/kit';
import { setLockOn } from '../../ui/lock';
import { copyText } from './profile-bits';
import { Qr } from './profile-qr';

export function MeForm({ me, onDone }: { me: Me; onDone: () => void }) {
  const [name, setName] = useState(me.name);
  const [photo, setPhoto] = useState(me.photo);
  const [color, setColor] = useState(me.color);
  const [upi, setUpi] = useState(me.upi ?? '');
  const [tried, setTried] = useState(false);
  const save = useSave(updateMe);
  const bad = upiProblem(upi);
  const send = async () => {
    setTried(true);
    if (!name.trim() || bad) return haptic.error();
    // Only what changed. The photo we already have is an address, not a picture to send.
    const ok = await save.run({ ...(name.trim() !== me.name && { name: name.trim() }), ...(photo !== me.photo && { photo: photo ?? null }), ...(color !== me.color && { color }), ...(upi.trim() !== (me.upi ?? '') && { upi: upi.trim() || null }) });
    if (!ok) return haptic.error();
    haptic.success();
    toast('Saved', { icon: 'check-circle' });
    onDone();
  };
  return (
    <form className="stack s4" noValidate onSubmit={e => { e.preventDefault(); void send(); }}>
      <PhotoPicker photo={photo} color={color} name={name} onPhoto={setPhoto} onColor={setColor} />
      <TextField label="Your name" value={name} onChange={setName} maxLength={40} autoComplete="name" error={tried && !name.trim() ? 'Enter your name' : undefined} />
      <TextField label="Your UPI ID (optional)" value={upi} onChange={setUpi} maxLength={150} inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" placeholder="name@bank" error={tried ? bad : undefined} help="Friends pay you here. Check it: no bank verifies it" />
      <Problem error={save.error} />
      <Btn type="submit" wide busy={save.busy}>Save</Btn>
    </form>
  );
}

export const QrCard = ({ upi, name }: { upi: string; name: string }) => (
  <div className="stack s4" style={{ justifyItems: 'center' }}>
    <Qr upi={upi} name={name} size={240} />
    <div className="ctr"><b className="t4" style={{ overflowWrap: 'anywhere' }}>{name}</b><p className="bm" style={{ overflowWrap: 'anywhere' }}>{upi}</p></div>
    <Btn kind="b3" wide icon="copy" onClick={() => void copyText(upi, 'UPI ID copied')}>Copy UPI ID</Btn>
    <p className="mu ctr">Any UPI app can scan this. The person who pays types the amount and checks your name. Record the payment in Split afterwards.</p>
  </div>
);

/* ---------- deleting the account ---------- */

const Point = ({ icon, children }: { icon: IconName; children: string }) => <li className="row" style={{ alignItems: 'flex-start' }}><Icon n={icon} s={20} /><span className="bm grow">{children}</span></li>;

export function DeleteForm({ snap, onExport, onDone }: { snap: Snapshot; onExport: () => void; onDone: () => void }) {
  const [word, setWord] = useState('');
  const [tried, setTried] = useState(false);
  const [unsent, setUnsent] = useState(0);
  const save = useSave(deleteAccount);
  useEffect(() => { void unsentBills().then(setUnsent); }, []);
  const mine = snap.me.personId;
  const nameOf = (id: string) => snap.people.find(p => p.id === id)?.name ?? 'Someone';
  const good = word.trim() === 'DELETE';
  const go = async () => {
    setTried(true);
    if (!good) return haptic.error();
    if (!(await save.run({ confirm: 'DELETE' }))) return haptic.error();
    setLockOn(false);
    onDone();
    toast('Your account is deleted', { icon: 'check-circle' });
  };
  return (
    <form className="stack s6" noValidate onSubmit={e => { e.preventDefault(); void go(); }}>
      {snap.balances.length > 0 && (
        <section className="stack s2">
          <Banner tone="pend" icon="alert-circle" title="Some balances are still open">Deleting your account does not settle them. Your friends still see them.</Banner>
          <ul className="lst">{snap.balances.map(b => {
            const owed = b.to === mine;
            return <li key={b.scope + b.from + b.to} className="li"><span className="tx"><b className="cut">{nameOf(owed ? b.from : b.to)}</b><small className="cut">{b.scope === DIRECT ? 'Bills outside groups' : snap.groups.find(g => g.id === b.scope)?.name ?? 'A group'}</small></span><span className={`rr ${owed ? 'tx-o' : 'tx-w'}`}><b className="num">{rupees(b.amount)}</b><small><Icon n={owed ? 'arrow-up-right' : 'arrow-down-left'} />{owed ? 'owes you' : 'you owe'}</small></span></li>;
          })}</ul>
        </section>
      )}
      {snap.pending.length > 0 && <Banner tone="pend" icon="clock" title={`${count(snap.pending.length, 'payment')} not confirmed yet`}>Sort this out first if you can.</Banner>}
      {unsent > 0 && <Banner tone="owe" icon="alert-triangle" title={`${count(unsent, 'bill')} not sent yet`}>{unsent === 1 ? 'It is' : 'They are'} only on this phone and will be lost.</Banner>}
      <section className="stack s2"><h3 className="t4">What goes</h3><ul className="stack s2">
        <Point icon="trash">Your name, email, photo and UPI ID</Point>
        <Point icon="trash">Your friends list, settings and Activity</Point>
        <Point icon="trash">Bill links and invites you made. They stop working</Point>
      </ul></section>
      <section className="stack s2"><h3 className="t4">What stays</h3><ul className="stack s2">
        <Point icon="users">Bills and payments you shared, under the name “Deleted user”, so your friends’ totals stay right</Point>
        <Point icon="users">Groups you own. They pass to the member who has been there longest</Point>
      </ul></section>
      <button type="button" className="lk" style={{ justifySelf: 'start' }} onClick={onExport}><Icon n="download" s={18} />Save a copy of my bills first</button>
      <TextField label="Type DELETE to confirm" value={word} onChange={setWord} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={12} error={tried && !good ? 'Type DELETE in capital letters' : undefined} help="This cannot be undone" />
      <Problem error={save.error} />
      <Btn type="submit" kind="b5" wide busy={save.busy}>Delete my account</Btn>
    </form>
  );
}
