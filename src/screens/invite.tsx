import { useState } from 'react';
import { connectInvite, openInvite } from '../data/actions';
import { useMe } from '../data/hooks';
import { go, type ScreenProps } from '../nav';
import { Banner, Bar, Btn, count, Dialog, Empty, ErrorState, haptic, Illo, Problem, Skeleton, toast } from '../ui/kit';
import { useSave } from '../data/hooks';
import { useLoad } from './parts/profile-bits';

/**
 * Where an invite link lands after signing in. Before that, the start screens say who invited you and keep this address.
 * A friend may have added bills for you under a name. They become yours only if you say so.
 */
export default function Invite({ id: code }: ScreenProps) {
  const me = useMe();
  const q = useLoad(() => openInvite(code), code);
  const join = useSave(connectInvite);
  const [ask, setAsk] = useState(false);
  const home = () => go('/', { replace: true });
  const i = q.data;
  const answer = async (accept: boolean, said: string) => {
    if (await join.run({ code, accept })) {
      haptic.success();
      toast(said, { icon: 'check-circle' });
      go(accept && i?.groupName ? '/splits' : '/', { replace: true });
      return true;
    }
    haptic.error();
    return false;
  };
  const body = () => {
    if (!i && q.loading) return <Skeleton kind="page" />;
    if (!i) return ['gone', 'not-found'].includes(q.error?.code ?? '')
      ? <Empty icon="link" title="This invite does not work" text={q.error!.message} action={<Btn size="md" onClick={home}>Go to Home</Btn>} />
      : <ErrorState title="The invite did not open" error={q.error} busy={q.loading} onRetry={() => void q.reload()} />;
    const { fromName: from, groupName: group, personName: name, billCount: bills } = i;
    const title = name ? `Are you ${name} on ${from.split(/\s+/)[0]}’s bills?` : group ? `Join ${group}?` : `Connect with ${from}?`;
    const text = name
      ? `${from} added ${name} to ${bills ? count(bills, 'bill') : 'Split'}${group ? ` and to the group ${group}` : ''}. If that is you, ${bills ? 'those bills and balances become yours' : 'say yes to connect'}.`
      : group ? `${from} invited you to this group. You will see its bills and members.` : `${from} invited you. You can then share bills with each other.`;
    return (
      <>
        <Illo n={name ? 'split' : 'people'} />
        <div className="ctr stack s2"><h1 className="t1">{title}</h1><p className="lede" style={{ overflowWrap: 'anywhere' }}>{text}</p></div>
        {name && <Banner tone="info" icon="user" title={`You are signed in as ${me?.name ?? ''}`}><span style={{ overflowWrap: 'anywhere' }}>{me?.email}</span></Banner>}
        <Problem error={join.error} />
      </>
    );
  };
  return (
    <>
      <Bar title="Invite" onBack={home} closeIcon />
      <div className="pad stack s6" style={{ margin: 'auto 0', paddingBlock: 16 }}>{body()}</div>
      {i && <div className="foot">
        <Btn wide busy={join.busy} onClick={() => void answer(true, i.groupName ? `You joined ${i.groupName}` : i.personName && i.billCount ? 'The bills are yours now' : `You are connected with ${i.fromName}`)}>{i.personName ? 'Yes, that is me' : i.groupName ? 'Join group' : 'Connect'}</Btn>
        {i.personName ? <Btn kind="" wide disabled={join.busy} onClick={() => setAsk(true)}>No, not me</Btn> : <Btn kind="" wide disabled={join.busy} onClick={home}>Not now</Btn>}
      </div>}
      <Dialog open={ask} title={`Not ${i?.personName ?? 'you'}?`} text={`The bills stay with ${i?.personName ?? 'that person'}. You and ${i?.fromName ?? 'your friend'} are connected as friends, and this link cannot be used again.`} yes="Not me" no="Go back" onClose={() => setAsk(false)}
        onYes={async () => { if (!(await answer(false, `You are connected with ${i?.fromName}`))) setAsk(false); }} />
    </>
  );
}
