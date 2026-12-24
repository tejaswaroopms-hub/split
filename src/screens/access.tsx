import { useState } from 'react';
import type { Access as Entry } from '../../shared/api';
import { niceDate, isoDate } from '../../shared/money/format';
import { setAccess } from '../data/actions';
import { useMe, usePerson, useQuery, useSave } from '../data/hooks';
import { go } from '../nav';
import { Bar, Btn, Chip, Dialog, Empty, ErrorState, haptic, Head, Problem, Search, Skeleton, TextField, toast } from '../ui/kit';
import { useSure } from './parts/profile-bits';

/** Only the owner sees this: who may sign in to Split. */
export default function Access() {
  const me = useMe();
  const q = useQuery<{ people: Entry[]; limit: number }>(me?.owner ? '/access' : null);
  const [word, setWord] = useState('');
  const [gone, setGone] = useState<Entry>();
  const remove = useSure(setAccess);
  const all = q.data?.people ?? [];
  const waiting = all.filter(p => p.status === 'waiting');
  const allowed = all.filter(p => p.status === 'allowed');
  const refused = all.filter(p => p.status === 'refused');
  const fits = (p: Entry) => `${p.name ?? ''} ${p.email}`.toLowerCase().includes(word.trim().toLowerCase());
  return (
    <>
      <Bar title="People allowed" />
      <div className="pad stack s6" style={{ paddingBlock: '8px 40px' }}>
        {!me || (me.owner && !q.data && q.loading) ? <Skeleton kind="page" /> : !me.owner ? <Empty icon="lock" title="Only for the owner" text="The person who runs Split decides who may sign in." action={<Btn kind="b3" size="md" onClick={() => go('/profile')}>Back to Profile</Btn>} />
          : !q.data ? <ErrorState error={q.error} onRetry={() => void q.reload()} /> : (
            <>
              <p className="lede">Split is private. Only these people can sign in. <b className="num">{allowed.length} of {q.data.limit}</b> places are used.</p>
              {waiting.length > 0 && <section className="stack"><Head>Waiting ({waiting.length})</Head>{waiting.map(p => <Waiting key={p.emailHash} p={p} />)}</section>}
              <Add known={all} />
              <section className="stack s2">
                <Head>Can sign in</Head>
                {allowed.length > 8 && <Search value={word} onChange={setWord} placeholder="Search people" />}
                <div className="lst">{allowed.filter(fits).map(p => {
                  const you = p.email.toLowerCase() === me.email.toLowerCase();
                  return <div key={p.emailHash} className="li"><Who p={p} />{you ? <Chip tone="paid" icon="user">You</Chip> : <Btn kind="" size="sm" label={`Remove ${p.name ?? p.email}`} onClick={() => setGone(p)}>Remove</Btn>}</div>;
                })}</div>
                {!allowed.some(fits) && <Empty icon="search" title="Nobody found" text="Try a shorter word." />}
              </section>
              {refused.length > 0 && <section className="stack s2"><Head>Not let in</Head><div className="lst">{refused.map(p => <Refused key={p.emailHash} p={p} />)}</div></section>}
            </>
          )}
      </div>
      <Dialog open={!!gone} title={`Remove ${gone?.name ?? gone?.email ?? ''}?`} text="They are signed out at once and cannot sign in again. Bills they share with others stay as they are." yes="Remove" danger onClose={() => setGone(undefined)}
        onYes={async () => { await remove({ email: gone!.email, status: 'refused' }); toast('Removed', { icon: 'check-circle' }); }} />
    </>
  );
}

function Who({ p }: { p: Entry }) {
  const by = usePerson(p.invitedBy);
  return <span className="tx"><b className="cut">{p.name ?? p.email}</b>{p.name && <small className="cut">{p.email}</small>}<small className="cut">{by ? `Invited by ${by.name} · ` : ''}{p.status === 'waiting' ? 'Asked' : p.status === 'allowed' ? 'Allowed' : 'Not let in'} {niceDate(isoDate(new Date(p.at))).replace(/^[TY]/, c => c.toLowerCase())}</small></span>;
}
function useAnswer(p: Entry) {
  const save = useSave(setAccess);
  const say = async (status: 'allowed' | 'refused') => { if (await save.run({ email: p.email, status })) { haptic.success(); toast(status === 'allowed' ? `${p.name ?? p.email} can sign in now` : 'Not let in. You can change this below', { icon: 'check-circle' }); } else haptic.error(); };
  return { save, say };
}
function Waiting({ p }: { p: Entry }) {
  const { save, say } = useAnswer(p);
  return <div className="card stack"><div className="li" style={{ padding: 0, border: 0, minHeight: 0 }}><Who p={p} /></div><Problem error={save.error} /><div className="pair"><Btn kind="" size="md" wide disabled={save.busy} label={`Not now, ${p.name ?? p.email}`} onClick={() => void say('refused')}>Not now</Btn><Btn kind="b3" size="md" wide busy={save.busy} label={`Approve ${p.name ?? p.email}`} onClick={() => void say('allowed')}>Approve</Btn></div></div>;
}
function Refused({ p }: { p: Entry }) {
  const { save, say } = useAnswer(p);
  return <div><div className="li"><Who p={p} /><Btn kind="b3" size="sm" busy={save.busy} label={`Allow ${p.name ?? p.email}`} onClick={() => void say('allowed')}>Allow</Btn></div>{save.error && <div className="pad" style={{ paddingBlock: 8 }}><Problem error={save.error} /></div>}</div>;
}

function Add({ known }: { known: Entry[] }) {
  const [email, setEmail] = useState('');
  const [bad, setBad] = useState('');
  const save = useSave(setAccess);
  const add = async () => {
    const e = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { haptic.error(); return setBad('This should look like name@gmail.com'); }
    if (known.some(p => p.email.toLowerCase() === e && p.status === 'allowed')) { haptic.error(); return setBad('This person can already sign in'); }
    if (await save.run({ email: e, status: 'allowed' })) { haptic.success(); toast(`${e} can sign in now`, { icon: 'check-circle' }); setEmail(''); } else haptic.error();
  };
  return (
    <form className="card stack" noValidate onSubmit={e => { e.preventDefault(); void add(); }}>
      <TextField label="Let someone in by email" value={email} onChange={v => { setEmail(v); setBad(''); save.clear(); }} type="email" inputMode="email" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={200} placeholder="name@gmail.com" error={bad || undefined} help="Use the email of their Google account" />
      <Problem error={save.error} />
      <Btn type="submit" wide icon="user-plus" busy={save.busy}>Allow this email</Btn>
    </form>
  );
}
