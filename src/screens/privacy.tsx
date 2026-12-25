import type { ReactNode } from 'react';
import { useConfig } from '../data/hooks';
import { Banner, Bar, Icon, type IconName } from '../ui/kit';

const Part = ({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) => (
  <section className="row" style={{ alignItems: 'flex-start' }}><span className="lead"><Icon n={icon} /></span><div className="grow stack s2"><h2 className="t4" style={{ paddingTop: 8 }}>{title}</h2>{children}</div></section>
);

export default function Privacy() {
  const contact = useConfig()?.privacyContact;
  return (
    <>
      <Bar title="Privacy note" />
      <div className="pad stack s6" style={{ paddingBlock: '8px 40px' }}>
        <p className="lede">Split is a private app for a small group of friends. This is what it keeps, and why.</p>
        <Banner tone="paid" icon="shield" title="Split never moves money">It never asks for a UPI PIN, a card number or a bank password. If someone asks for these in Split's name, do not give them.</Banner>
        <Part icon="user" title="What is stored">
          <p className="bm">Your name and email. If you use a password, only Google Firebase gets it, never our server. Your photo and UPI ID, only if you add them. The bills, payments, comments and receipt images that you and your friends add.</p>
          <p className="bm">People you share a bill or group with can see your name, photo, UPI ID and the bills you share. We do not show ads or sell anything.</p>
        </Part>
        <Part icon="users" title="Google contacts">
          <p className="bm">When you continue with Google, it asks if Split may read your contacts. You can leave those boxes unticked and still use Split. Contacts are read by your phone and stay on it. To find friends who use Split, only scrambled codes of their emails are sent. We compare them and do not keep them.</p>
          <p className="bm">If you add a friend with their email, we keep only a scrambled code of it. It connects them to your bills when they join.</p>
        </Part>
        <Part icon="image" title="Receipt images">
          <p className="bm">Your phone reads the text itself. The image is stored privately, and only people on that bill can open it.</p>
        </Part>
        <Part icon="lock" title="Where it is kept">
          <p className="bm">In Singapore. It is encrypted on the way and where it is stored.</p>
          <p className="bm">We use three services: Vercel runs the app and keeps receipt images, Neon holds the database, and Google Firebase handles sign-in and alerts.</p>
        </Part>
        <Part icon="trash" title="Deleting your account">
          <p className="bm">You can do this yourself in Profile. Your name, email, photo and UPI ID are removed. Bills you shared stay for your friends, under the name "Deleted user", so their totals stay right.</p>
        </Part>
        <Part icon="mail" title="Questions or complaints">
          <p className="bm">{contact ? <>Write to {contact.includes('@') ? <a className="lk in" style={{ overflowWrap: 'anywhere' }} href={`mailto:${contact}`}>{contact}</a> : <b>{contact}</b>}. We will answer you there.</> : 'The contact is not set yet. New people cannot join until it is.'}</p>
        </Part>
      </div>
    </>
  );
}
