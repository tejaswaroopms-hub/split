import { useEffect, useRef, useState } from 'react';
import { fullDate, isoDate } from '../../../shared/money/format';
import { createInvite } from '../../data/actions';
import { useSave } from '../../data/hooks';
import { ActionRow, Btn, ErrorState, haptic, Icon, Sheet, Skeleton, type IconName } from '../../ui/kit';
import { copyText } from './profile-bits';

export interface Invited { name: string; email?: string; phone?: string; /** A friend added by name, whose bills wait for them. */ personId?: string; groupId?: string }
type Made = { url: string; expiresAt: number };

const words = (who: string, url: string) => `Hi ${who.split(/\s+/)[0]}, I use Split to share bills with friends. It shows who owes whom. Join me here: ${url}`;
/** An Indian mobile number without its country code gets 91. */
const digits = (phone = '') => { const d = phone.replace(/\D/g, '').replace(/^0+/, ''); return d.length === 10 ? '91' + d : d.length > 10 && d.length < 16 ? d : ''; };

/** Ways to send an invite. Split never sends anything itself: the other app opens with the text, and you press send. */
export function InviteSheet({ who, onClose, onSent, onAdd }: { who?: Invited; onClose: () => void; onSent?: (w: Invited) => void; /** Offers to add them by name as well. */ onAdd?: (w: Invited) => void }) {
  // The words stay while the sheet slides away.
  const [last, setLast] = useState(who);
  useEffect(() => { if (who) setLast(who); }, [who]);
  const w = who ?? last;
  return <Sheet open={!!who} title={`Invite ${w?.name ?? ''}`} onClose={onClose}>{w && <Ways key={(w.personId ?? '') + w.name + (w.email ?? w.phone ?? '')} who={w} onClose={onClose} onSent={onSent} onAdd={onAdd} />}</Sheet>;
}

const Way = ({ icon, label, note, href, onClick }: { icon: IconName; label: string; note: string; href: string; onClick: () => void }) => (
  <a className="li" style={{ paddingInline: 4, background: 'none', color: 'inherit', textDecoration: 'none' }} href={href} target={href.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer" onClick={() => { haptic.tap(); onClick(); }}>
    <Icon n={icon} /><span className="tx"><b>{label}</b><small className="cut">{note}</small></span>
  </a>
);

/** One link per friend while the app is open, so looking twice does not make two. */
const made = new Map<string, Made>();
function Ways({ who, onClose, onSent, onAdd }: { who: Invited; onClose: () => void; onSent?: (w: Invited) => void; onAdd?: (w: Invited) => void }) {
  const key = [who.personId, who.groupId, who.email ?? who.phone ?? who.name].join('|');
  const [link, setLink] = useState(() => made.get(key));
  const save = useSave(createInvite);
  const asked = useRef(false);
  const make = async () => {
    const out = await save.run({ personId: who.personId, groupId: who.groupId });
    if (out) { made.set(key, out); setLink(out); }
  };
  useEffect(() => { if (!link && !asked.current) { asked.current = true; void make(); } }, []);
  if (!link) return save.error ? <ErrorState title="The link is not ready" error={save.error} busy={save.busy} onRetry={() => void make()} /> : <Skeleton n={3} />;
  const text = words(who.name, link.url);
  const sent = () => onSent?.(who);
  const phone = digits(who.phone);
  return (
    <div className="stack">
      <p className="lede">Choose where to send the link. Nothing goes out until you press send there.</p>
      <div>
        <Way icon="message" label="WhatsApp" note={phone ? who.phone! : 'Choose the chat there'} href={`https://wa.me/${phone}?text=${encodeURIComponent(text)}`} onClick={sent} />
        <Way icon="mail" label="Email" note={who.email ?? 'Type the address there'} href={`mailto:${encodeURIComponent(who.email ?? '')}?subject=${encodeURIComponent('Join me on Split')}&body=${encodeURIComponent(text)}`} onClick={sent} />
        {'share' in navigator && <ActionRow icon="share" label="Another app" note="Opens your phone’s share list" onClick={() => { navigator.share({ text }).then(sent, () => {}); }} />}
        <ActionRow icon="copy" label="Copy the link" note="Paste it anywhere" onClick={() => { void copyText(link.url, 'Link copied').then(ok => { if (ok) sent(); }); }} />
        {onAdd && !who.personId && <ActionRow icon="user-plus" label="Only add to my friends" note="Split bills with them now. They can join later" onClick={() => { onClose(); onAdd(who); }} />}
      </div>
      <p className="mu">The link works once, until {fullDate(isoDate(new Date(link.expiresAt)))}. {who.personId ? `When ${who.name} joins, Split asks if the bills you added are theirs. ` : ''}The person who runs Split may have to approve new people first.</p>
      <Btn kind="b3" wide onClick={onClose}>Done</Btn>
    </div>
  );
}
