import { useState } from 'react';
import type { Theme } from '../../shared/api';
import { today } from '../../shared/money/format';
import { exportUrl } from '../data/actions';
import { call } from '../data/api';
import { useSnapshot } from '../data/hooks';
import { signOut, unsentBills } from '../device/google';
import { install, installed, isApple, useInstall } from '../device/install';
import { go, type ScreenProps } from '../nav';
import { Avatar, Btn, Chip, count, Dialog, explain, haptic, Segmented, Sheet, Skeleton, Switch, toast } from '../ui/kit';
import { setLockOn, useLockOn } from '../ui/lock';
import { copyText, Line, quickMe, Section } from './parts/profile-bits';
import { InstallSteps } from './parts/profile-install';
import { DeleteForm, MeForm, QrCard } from './parts/profile-me';
import { Qr } from './parts/profile-qr';

/** Loaded first, so a missing connection gives words and not a broken file. */
async function saveCsv() {
  const blob = await (await call(exportUrl.replace(/^\/api/, ''))).blob();
  const file = new File([blob], `split-${today()}.csv`, { type: 'text/csv' });
  // An installed iPhone app has no downloads, so it offers the share sheet.
  if (isApple() && installed() && navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }).catch(() => {});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  toast('Saved to your downloads', { icon: 'check-circle' });
}

export default function Profile({ query }: ScreenProps) {
  const snap = useSnapshot();
  const offer = useInstall();
  const locked = useLockOn();
  const [sheet, setSheet] = useState<'' | 'me' | 'qr' | 'install' | 'delete'>(query.has('edit') ? 'me' : '');
  const [leaving, setLeaving] = useState<number>();
  const [busy, setBusy] = useState(false);
  if (!snap) return <div className="pad" style={{ paddingTop: 24 }}><Skeleton kind="page" /></div>;
  const { me } = snap;
  const close = () => setSheet('');
  const csv = async () => {
    if (busy) return;
    setBusy(true);
    try { await saveCsv(); } catch (e) { haptic.error(); toast(explain(e), { icon: 'alert-circle' }); }
    setBusy(false);
  };
  const waiting = snap.actions.filter(a => a.kind === 'access-asks').length;
  const alerts = Object.values(me.settings.push).filter(Boolean).length;
  return (
    <div className="pad stack s6" style={{ paddingTop: 12 }}>
      <h1 className="t1">Profile</h1>
      <div className="stack s2" style={{ justifyItems: 'center' }}>
        <Avatar who={me} size="xl" />
        <div className="ctr" style={{ maxWidth: '100%' }}><h2 className="t2" style={{ overflowWrap: 'anywhere' }}>{me.name}</h2><p className="mu" style={{ overflowWrap: 'anywhere' }}>{me.email}</p></div>
        <Btn kind="b3" size="sm" icon="edit" onClick={() => setSheet('me')}>Edit details</Btn>
      </div>

      <section className="hero" aria-label="Your UPI ID">
        {me.upi ? (
          <div className="row" style={{ gap: 16 }}>
            <div className="grow stack s2"><span className="l">Your UPI ID</span><b className="t4" style={{ overflowWrap: 'anywhere' }}>{me.upi}</b><span style={{ justifySelf: 'start', maxWidth: '100%' }}><Btn kind="bw" size="sm" icon="copy" label="Copy UPI ID" onClick={() => void copyText(me.upi!, 'UPI ID copied')}>Copy</Btn></span></div>
            <button type="button" aria-label="Show a larger QR code" onClick={() => { haptic.tap(); setSheet('qr'); }}><Qr upi={me.upi} name={me.name} size={112} /></button>
          </div>
        ) : <><div className="stack s2"><b className="t4">Let friends pay you by scanning</b><p className="bm">Add your UPI ID, and Split makes a QR code for it. Split never moves money.</p></div><Btn kind="bw" size="md" wide icon="plus" onClick={() => setSheet('me')}>Add UPI ID</Btn></>}
      </section>

      <section className="card stack"><h2 className="bl">Appearance</h2><Segmented<Theme> id="theme" label="Appearance" value={me.settings.theme} onChange={theme => void quickMe({ settings: { theme } })} options={[['light', 'Light'], ['dark', 'Dark'], ['auto', 'Automatic']]} /></section>

      <Section title="People">
        <Line icon="users" label="Friends and contacts" note="Find, add and invite people" onClick={() => go('/contacts')} />
        {me.owner && <Line icon="user-plus" label="People allowed" note="Who may sign in to Split" chip={waiting > 0 && <Chip tone="pend" icon="clock">{waiting} waiting</Chip>} onClick={() => go('/access')} />}
      </Section>
      <Section title="Settings">
        <Line icon="bell" label="Alerts" note={`${alerts} of 5 kinds on${me.settings.quiet ? ', with quiet hours' : ''}`} onClick={() => go('/alerts')} />
        <Line icon="lock" label="Security" note={locked ? 'App lock is on' : 'App lock and signed-in devices'} onClick={() => go('/security')} />
      </Section>
      <Section title="Privacy">
        <Switch icon="search" label="Friends can find me" note="People who have your email can see that you use Split" on={me.findable} onChange={findable => void quickMe({ findable })} />
        <Switch icon="qr" label="Bill links show my UPI ID" note="So friends without Split can pay you" on={me.linksShowUpi} onChange={linksShowUpi => void quickMe({ linksShowUpi })} />
        <Line icon="shield" label="Privacy note" note="What Split keeps, and who to ask" onClick={() => go('/privacy')} />
      </Section>
      <Section title="Your data">
        <Line icon="download" label="Export to a spreadsheet" note={busy ? 'Getting your bills ready' : 'All your bills and payments, as a CSV file'} onClick={() => void csv()} />
        {offer !== 'installed' && <Line icon="smartphone" label="Install the app" note="Opens from your Home Screen, also offline" onClick={async () => { if (offer !== 'prompt') return setSheet('install'); if (await install()) toast('Split is on your Home Screen', { icon: 'check-circle' }); }} />}
        <Line icon="log-out" label="Sign out" onClick={async () => setLeaving(await unsentBills())} />
        <Line icon="trash" label="Delete account" danger onClick={() => setSheet('delete')} />
      </Section>
      <p className="mu ctr">Split keeps a record of bills. It never moves money.</p>

      <Sheet open={sheet === 'me'} title="Your details" onClose={close}><MeForm me={me} onDone={close} /></Sheet>
      <Sheet open={sheet === 'qr' && !!me.upi} title="Scan to pay me" onClose={close}><QrCard upi={me.upi ?? ''} name={me.name} /></Sheet>
      <Sheet open={sheet === 'install'} title="Install the app" onClose={close}><div className="stack s4"><p className="lede">Split then opens like any other app, and shows your saved bills without internet.</p><InstallSteps /></div></Sheet>
      <Sheet open={sheet === 'delete'} title="Delete your account" onClose={close}><DeleteForm snap={snap} onExport={() => void csv()} onDone={close} /></Sheet>
      <Dialog open={leaving !== undefined} title="Sign out?" danger={!!leaving} yes={leaving ? 'Delete and sign out' : 'Sign out'} onClose={() => setLeaving(undefined)}
        text={leaving ? `${count(leaving, 'bill')} on this phone ${leaving === 1 ? 'was' : 'were'} not sent yet. If you sign out now, ${leaving === 1 ? 'it' : 'they'} will be deleted. Connect to the internet first to keep ${leaving === 1 ? 'it' : 'them'}.` : 'Saved bills and contacts leave this phone. Your bills are there again when you sign in.'}
        onYes={async () => { await signOut({ dropUnsent: !!leaving }); setLockOn(false); }} />
    </div>
  );
}
