import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { Person } from '../../shared/api';
import { stamp } from '../../shared/money/format';
import { addFriend, addPerson, matchContacts } from '../data/actions';
import { useMe, usePeople, useSave } from '../data/hooks';
import { canPickContacts, fingerprint, forgetContacts, markInvited, pickContacts, readContactFile, saveContacts, useContacts, type Contact } from '../device/contacts';
import { prepareGoogle, readGoogleContacts } from '../device/google';
import { go } from '../nav';
import { Avatar, Banner, Bar, Btn, Chip, count, Dialog, Empty, explain, haptic, Head, Icon, Problem, Search, Sheet, Skeleton, TextField, toast, type IconName } from '../ui/kit';
import { Line, Section } from './parts/profile-bits';
import { InviteSheet, type Invited } from './parts/profile-invite';
import { check, forgetMatch, personOf, useMatch } from './parts/profile-match';

const WHY: [IconName, string][] = [
  ['users', 'See which friends are already on Split, and invite the others'],
  ['lock', 'Your contacts stay on this phone. Split does not save them'],
  ['shield', 'To find friends, only scrambled codes of their emails are sent. We compare them and do not keep them'],
];
const keyOf = (c: Contact) => c.email ?? c.phone ?? c.name;
const colour = (s: string) => [...s].reduce((a, x) => a + x.charCodeAt(0), 0) % 4;
const PAGE = 60;

export default function Contacts() {
  const me = useMe();
  const people = usePeople();
  const book = useContacts();
  const { of, busy: checking, problem } = useMatch();
  const [google, setGoogle] = useState<boolean>();
  const [busy, setBusy] = useState<'' | 'google' | 'phone' | 'file'>('');
  const [error, setError] = useState('');
  const [word, setWord] = useState('');
  const [invite, setInvite] = useState<Invited>();
  const [hand, setHand] = useState<{ name: string; email: string }>();
  const [forget, setForget] = useState(false);
  const [all, setAll] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const q = useDeferredValue(word.trim().toLowerCase());

  useEffect(() => { let on = true; void prepareGoogle().then(g => on && setGoogle(g), () => on && setGoogle(false)); return () => { on = false; }; }, []);
  const size = book?.list.length ?? 0;
  useEffect(() => { if (book) void check(book.list); }, [size]);

  /** Contacts from any place. Saying no never blocks anything: the other ways stay on screen. */
  const load = async (from: 'google' | 'phone' | 'file', read: () => Promise<Contact[]>) => {
    if (busy || !me) return;
    setBusy(from);
    setError('');
    try {
      const list = await read();
      if (!list.length) throw { code: 'invalid', message: from === 'file' ? 'No people were found in this file. Choose a contacts file that ends in .vcf' : from === 'google' ? 'This Google account has no saved contacts. Try another way below' : 'Nobody was chosen' };
      haptic.success();
      void check(list, from === 'google');
    } catch (e) { haptic.error(); setError(explain(e)); }
    setBusy('');
  };
  const fromGoogle = () => load('google', () => readGoogleContacts(me!.email));
  const fromPhone = () => load('phone', async () => { const l = await pickContacts(); if (l.length) saveContacts(l); return l; });
  const fromFile = (f: File) => load('file', async () => { const l = await readContactFile(f, me!.email); if (l.length) saveContacts(l); return l; });

  const friends = people.filter(p => p.friend && p.kind !== 'deleted' && !p.blocked);
  const friendsNow = friends.filter(p => p.name.toLowerCase().includes(q));
  const { on, off } = useMemo(() => {
    const on: { c: Contact; p: Person }[] = [];
    const off: Contact[] = [];
    for (const c of book?.list ?? []) {
      if (q && !`${c.name} ${c.emails?.join(' ') ?? c.email ?? ''} ${c.phone ?? ''}`.toLowerCase().includes(q)) continue;
      const p = personOf(of, c);
      if (p) on.push({ c, p }); else off.push(c);
    }
    return { on, off };
  }, [book, of, q]);
  if (!me) return <><Bar title="Friends and contacts" /><div className="pad"><Skeleton kind="page" /></div></>;
  const nothing = !!q && !friendsNow.length && !on.length && !off.length;
  return (
    <>
      <Bar title="Friends and contacts" />
      <div className="pad stack s6" style={{ paddingBlock: '8px 40px' }}>
        {friends.length + size > 8 && <Search value={word} onChange={setWord} placeholder="Search friends and contacts" />}
        {nothing && <Empty icon="search" title="Nobody found" text="Try a shorter word, or add them by hand." action={<Btn kind="b3" size="md" icon="plus" onClick={() => setHand({ name: word.trim(), email: '' })}>Add “{word.trim().slice(0, 24)}”</Btn>} />}

        {friendsNow.length > 0 && (
          <section className="stack s2"><Head>Your friends ({friendsNow.length})</Head>
            <div className="lst">{friendsNow.slice(0, all || q ? 200 : 5).map(p => (
              <div key={p.id} className="li" style={{ padding: 0 }}>
                <button type="button" className="row grow" style={{ minHeight: 64, padding: '12px 0 12px 16px' }} onClick={() => { haptic.tap(); go('/person/' + p.id); }}><Avatar who={p} /><span className="tx"><b className="cut">{p.name}</b><small>{p.kind === 'user' ? 'On Split' : 'Added by name'}</small></span></button>
                <span style={{ paddingRight: 12 }}>{p.mine ? <Btn kind="b3" size="sm" label={`Invite ${p.name}`} onClick={() => setInvite({ name: p.name, personId: p.id })}>Invite</Btn> : <Icon n="chevron" s={18} />}</span>
              </div>
            ))}</div>
            {!all && !q && friendsNow.length > 5 && <Btn kind="" wide onClick={() => setAll(true)}>Show all {friendsNow.length}</Btn>}
          </section>
        )}

        {!book ? (
          <section className="card stack s4">
            <h2 className="t3">Find friends in your Google contacts</h2>
            <ul className="stack">{WHY.map(([i, t]) => <li key={t} className="row" style={{ alignItems: 'flex-start' }}><span className="lead"><Icon n={i} /></span><span className="bm grow">{t}</span></li>)}</ul>
            {error && <Banner tone="pend" icon="info" title={error}>You can still add friends in the ways below.</Banner>}
            {google === false ? <Banner tone="info" icon="info" title="Google contacts are not available here">Use one of the ways below. They work just as well.</Banner>
              : <Btn wide icon="users" busy={busy === 'google'} disabled={google === undefined} onClick={() => void fromGoogle()}>Load Google contacts</Btn>}
          </section>
        ) : (
          <>
            {error && <Banner tone="pend" icon="info" title={error} />}
            {checking && <p className="mu row s2" role="status"><i className="spin" style={{ width: 18, height: 18 }} aria-hidden="true" />Looking for friends who use Split</p>}
            {problem && <Banner tone="pend" icon="info" title="Not everyone was checked" action={!/tomorrow/.test(problem) && <button type="button" className="lk" onClick={() => void check(book.list)}>Try again</button>}>{problem}</Banner>}
            {on.length > 0 && <section className="stack s2"><Head>On Split ({on.length})</Head><div className="lst">{on.slice(0, 200).map(x => <Found key={keyOf(x.c)} {...x} added={people.some(p => p.id === x.p.id && p.friend)} />)}</div></section>}
            {off.length > 0 && <Others key={q} list={off} onInvite={c => setInvite({ name: c.name, email: c.email, phone: c.phone })} />}
            <p className="mu ctr">{count(size, 'contact')}, loaded {stamp(book.at)}. Kept on this phone only.</p>
            <div className="pair">{google !== false ? <Btn kind="b3" size="md" busy={busy === 'google'} onClick={() => void fromGoogle()}>Load again</Btn> : <Btn kind="b3" size="md" busy={checking} onClick={() => void check(book.list, true)}>Check again</Btn>}<Btn kind="b4" size="md" onClick={() => setForget(true)}>Forget</Btn></div>
          </>
        )}

        <Section title="Other ways">
          {canPickContacts() && <Line icon="smartphone" label="Choose from this phone" note="Split only sees the people you pick" onClick={() => void fromPhone()} />}
          <Line icon="upload" label="Use a contacts file" note={busy === 'file' ? 'Reading the file' : 'A .vcf file, shared from your contacts app'} onClick={() => file.current?.click()} />
          <Line icon="edit" label="Add by hand" note="A name is enough" onClick={() => setHand({ name: '', email: '' })} />
        </Section>
        <input ref={file} type="file" accept=".vcf,text/vcard,text/x-vcard" hidden aria-label="Contacts file" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void fromFile(f); }} />
      </div>
      <InviteSheet who={invite} onClose={() => setInvite(undefined)} onSent={w => markInvited({ name: w.name, email: w.email, phone: w.phone })} onAdd={w => setHand({ name: w.name, email: w.email ?? '' })} />
      <Sheet open={!!hand} title="Add a friend" onClose={() => setHand(undefined)}>{hand && <ByHand start={hand} onDone={() => setHand(undefined)} />}</Sheet>
      <Dialog open={forget} title="Forget these contacts?" text="They are removed from Split on this phone. Friends you added stay, and your phone's own contacts are not touched." yes="Forget" danger onClose={() => setForget(false)} onYes={() => { forgetContacts(); forgetMatch(); setWord(''); toast('Contacts removed from Split', { icon: 'check-circle' }); }} />
    </>
  );
}

function Found({ c, p, added }: { c: Contact; p: Person; added: boolean }) {
  const add = useSave(addFriend);
  return (
    <div>
      <div className="li"><Avatar who={p} /><span className="tx"><b className="cut">{c.name}</b><small className="cut">{p.name !== c.name ? `${p.name} · ` : ''}{c.email}</small></span>
        {added ? <Chip tone="paid" icon="check-circle">Added</Chip> : <Btn kind="b3" size="sm" icon="plus" busy={add.busy} label={`Add ${c.name}`} onClick={async () => { if (await add.run({ id: p.id })) { haptic.success(); toast(`${p.name} is in your friends`, { icon: 'check-circle', action: 'Add a bill', onAction: () => go('/add?person=' + p.id) }); } else haptic.error(); }}>Add</Btn>}
      </div>
      {add.error && <div className="pad" style={{ paddingBlock: 8 }}><Problem error={add.error} /></div>}
    </div>
  );
}

/** Grows while you scroll, so a thousand contacts stay smooth. */
function Others({ list, onInvite }: { list: Contact[]; onInvite: (c: Contact) => void }) {
  const [shown, setShown] = useState(PAGE);
  const end = useRef<HTMLDivElement>(null);
  const more = shown < list.length;
  useEffect(() => {
    if (!more) return;
    const look = new IntersectionObserver(([e]) => { if (e.isIntersecting) setShown(n => n + PAGE); }, { rootMargin: '600px' });
    look.observe(end.current!);
    return () => look.disconnect();
  }, [more, shown]);
  return (
    <section className="stack s2"><Head>Not on Split yet ({list.length})</Head>
      <div className="lst">{list.slice(0, shown).map(c => (
        <div key={keyOf(c)} className="li">
          <Avatar who={{ name: c.name, color: colour(c.name) }} /><span className="tx"><b className="cut">{c.name}</b><small className="cut">{c.email ?? c.phone}</small></span>
          <button type="button" className={`btn sm ${c.invited ? '' : 'b3'}`} aria-label={`${c.invited ? 'Invite again' : 'Invite'}, ${c.name}`} onClick={() => { haptic.tap(); onInvite(c); }}><span>{c.invited ? 'Invite again' : 'Invite'}</span></button>
        </div>
      ))}</div>
      {more && <div ref={end}><Btn kind="b3" wide onClick={() => setShown(shown + PAGE)}>Show more</Btn></div>}
    </section>
  );
}

/** With an email we first look if they already use Split, so nobody is in the list twice. */
function ByHand({ start, onDone }: { start: { name: string; email: string }; onDone: () => void }) {
  const [name, setName] = useState(start.name);
  const [email, setEmail] = useState(start.email);
  const [tried, setTried] = useState(false);
  const people = usePeople();
  const save = useSave(async (i: { name: string; email: string }, t) => {
    const emailHash = i.email ? await fingerprint(i.email) : undefined;
    const found = emailHash && (await matchContacts([emailHash]))[0]?.person;
    return found ? addFriend({ id: found.id }, t) : addPerson({ name: i.name, emailHash }, t);
  });
  const badEmail = email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const twin = people.find(p => p.friend && p.name.trim().toLowerCase() === name.trim().toLowerCase());
  const add = async () => {
    setTried(true);
    if (!name.trim() || badEmail) return haptic.error();
    const done = await save.run({ name: name.trim(), email: email.trim() });
    if (!done) return haptic.error();
    haptic.success();
    toast(done.person.kind === 'user' ? `${done.person.name} uses Split and is in your friends` : `${done.person.name} is in your friends`, { icon: 'check-circle', action: 'Add a bill', onAction: () => go('/add?person=' + done.person.id) });
    onDone();
  };
  return (
    <form className="stack s4" noValidate onSubmit={e => { e.preventDefault(); void add(); }}>
      <TextField label="Friend's name" value={name} onChange={setName} maxLength={40} autoComplete="off" autoFocus={!start.name} error={tried && !name.trim() ? 'Enter a name' : undefined} />
      <TextField label="Email (optional)" value={email} onChange={setEmail} type="email" inputMode="email" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={200} error={tried && badEmail ? 'This should look like name@gmail.com' : undefined} help="To find them on Split. If you invite them, only this email can take over their bills" />
      {twin && <Banner tone="pend" icon="info" title={`You already have ${twin.name}`}>Add a last name if this is someone else.</Banner>}
      <Problem error={save.error} />
      <Btn type="submit" wide icon="user-plus" busy={save.busy}>Add friend</Btn>
    </form>
  );
}
