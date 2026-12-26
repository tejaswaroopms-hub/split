import { useMemo, useState } from 'react';
import type { Group, Snapshot, Transfer } from '../../shared/api';
import { rupees, stamp } from '../../shared/money/format';
import { EXACT_LIMIT } from '../../shared/money/simplify';
import { applyPlan, undoPlan } from '../data/actions';
import { toProblem } from '../data/api';
import { useQuery, useSnapshot, type Query } from '../data/hooks';
import { go, type ScreenProps } from '../nav';
import { Avatar, Banner, Bar, Btn, count, D3, Dialog, Empty, ErrorState, haptic, Head, Icon, Rise, Skeleton, toast } from '../ui/kit';
import { isHere, Missing, useStep, useWho } from './parts/groups-bits';

interface Answer { now: Transfer[]; plan: Transfer[]; nets: Record<string, number>; exact: boolean }

export default function Simplify({ id }: ScreenProps) {
  const s = useSnapshot();
  const g = s?.groups.find(x => x.id === id);
  const q = useQuery<Answer>(g ? `/groups/${id}/simplify` : null);
  return (
    <>
      <Bar title="Simplify" />
      {!s ? <div className="pad"><Skeleton kind="page" /></div> : !g ? <Missing title="Group not found" text="You may have left it, or the link is old." />
        : <div className="pad stack s6" style={{ paddingBottom: 32 }}>{q.data ? <Plan s={s} g={g} q={q} a={q.data} /> : q.error ? <ErrorState error={q.error} busy={q.loading} onRetry={() => void q.reload()} /> : <Skeleton kind="page" />}</div>}
    </>
  );
}

function Plan({ s, g, q, a }: { s: Snapshot; g: Group; q: Query<Answer>; a: Answer }) {
  const { me, face, name } = useWho();
  const [ask, setAsk] = useState<'' | 'apply' | 'undo'>('');
  const [moved, setMoved] = useState(false);
  const apply = useStep(applyPlan);
  const undo = useStep(undoPlan);
  const owner = g.ownerId === me;
  const shorter = a.plan.length < a.now.length;
  const closed = g.archived || g.deleted;
  /** 409: someone added a bill in the meantime. Show the new plan and let them choose again. */
  const attempt = async (run: () => Promise<unknown>, said: string) => {
    try {
      await run();
      setMoved(false);
      haptic.success();
      toast(said, { icon: 'check-circle' });
    } catch (e) {
      if (toProblem(e).code !== 'conflict') throw e;
      haptic.warn();
      setMoved(true);
    }
    await q.reload();
  };
  const people = useMemo(() => [...new Set([...g.members.filter(isHere).map(m => m.id), ...Object.keys(a.nets).filter(k => a.nets[k])])].sort((x, y) => (a.nets[y] ?? 0) - (a.nets[x] ?? 0)), [g, a]);
  const stand = (id: string) => {
    const v = a.nets[id] ?? 0;
    const words = v > 0 ? (id === me ? 'you get back' : 'gets back') : id === me ? 'you pay' : 'pays';
    return (
      <div key={id} className="li" style={{ minHeight: 56, paddingBlock: 8 }}>
        <Avatar size="s" who={face(id)} /><b className="grow cut" style={{ fontWeight: 600 }}>{name(id)}</b>
        <span className={`rr ${v > 0 ? 'tx-o' : v < 0 ? 'tx-w' : 'tx-m'}`}>{v ? <><b className="num">{rupees(v)}</b><small><Icon n={v > 0 ? 'arrow-up-right' : 'arrow-down-left'} />{words}</small></> : <small>Settled up</small>}</span>
      </div>
    );
  };

  return (
    <>
      {moved && <Banner tone="pend" icon="refresh" title="The balances just changed">Someone added or changed something. This is what it looks like now. Check it and choose again.</Banner>}
      {!a.now.length ? <Empty art="done" title="Everyone is settled up" text="Nobody owes anything in this group." action={<Btn kind="b3" size="md" onClick={() => go('/group/' + g.id)}>Open the group</Btn>} /> : (
        <>
          <Rise className="hero">
            <div className="row between"><div className="grow"><div className="l cut">{g.name}</div><div className="big" style={{ fontSize: 30, lineHeight: '40px' }}>{count(shorter ? a.plan.length : a.now.length, 'payment')}</div><div className="l">{shorter ? `can settle everyone, instead of ${a.now.length}` : a.now.length === 1 ? 'settles everyone' : 'settle everyone'}</div></div><D3 n="split" s={68} /></div>
          </Rise>
          {g.plan && <Banner tone="paid" icon="check-circle" title="A simpler plan is in use" action={g.plan.canUndo && owner && <Btn kind="" size="sm" onClick={() => setAsk('undo')}>Undo</Btn>}>
            {name(g.plan.by)} chose it, {stamp(g.plan.at)}.{owner && !g.plan.canUndo && ' It cannot be undone now, because a payment was recorded after it.'}
          </Banner>}

          <div style={{ display: 'grid', gridTemplateColumns: shorter ? 'repeat(auto-fit, minmax(min(100%, 156px), 1fr))' : '1fr', gap: 12, alignItems: 'start' }}>
            <Side title="Now" list={a.now} g={g} settle={!closed} />
            {shorter && <Side title="Simpler plan" list={a.plan} g={g} strong />}
          </div>

          {shorter ? (
            <div className="stack s2">
              <p className="bm ctr"><b>Nobody's total changes.</b> Only who pays whom.</p>
              {!a.exact && <p className="mu ctr">More than {EXACT_LIMIT} people have a balance here, so this plan may not be the fewest payments possible. It still settles everyone exactly.</p>}
              {closed ? null : owner ? <Btn wide onClick={() => setAsk('apply')}>Use the simpler plan</Btn> : <Banner tone="info" icon="lock" title={`Only ${name(g.ownerId)} can use this plan`}>They own the group. You can look at it here.</Banner>}
            </div>
          ) : <p className="bm ctr">{a.exact ? 'This is already as few payments as possible.' : 'We did not find a plan with fewer payments.'}</p>}

          <section className="stack s2">
            <Head>Where everyone stands</Head>
            <div className="lst">{people.map(stand)}</div>
            {shorter && <p className="mu">These totals are the same with either plan.</p>}
          </section>
        </>
      )}

      <Dialog open={ask === 'apply'} title="Use the simpler plan?" yes="Use it" onClose={() => setAsk('')}
        text={`${count(a.now.length, 'payment')} become ${a.plan.length}. Nobody's total changes, and every member is told. You can undo it until someone records a payment.`}
        onYes={() => attempt(() => apply({ groupId: g.id, plan: a.plan }), 'The simpler plan is in use')} />
      <Dialog open={ask === 'undo'} title="Go back to the earlier payments?" text="Nobody's total changes, and every member is told." yes="Undo" no="Keep" onClose={() => setAsk('')}
        onYes={() => attempt(() => undo({ groupId: g.id }), 'Back to the earlier payments')} />
    </>
  );
}

/** One list of who pays whom. Lines with you come first. Only today's payments can be settled. */
function Side({ title, list, g, settle, strong }: { title: string; list: Transfer[]; g: Group; settle?: boolean; strong?: boolean }) {
  const { me, name, face } = useWho();
  // Two friends without the app cannot record a payment themselves, so the owner of the group can.
  const forThem = (t: Transfer) => g.ownerId === me && [t.from, t.to].every(id => face(id).kind === 'guest');
  const mine = (t: Transfer) => t.from === me || t.to === me;
  const other = (t: Transfer) => (t.from === me ? t.to : t.from);
  return (
    <section className="card" style={{ padding: 14, ...(strong ? { borderColor: 'var(--primary)' } : {}) }}>
      <h2 className="t4">{title}</h2><p className="mu">{count(list.length, 'payment')}</p>
      <ul>{[...list].sort((a, b) => Number(mine(b)) - Number(mine(a))).map(t => (
        <li key={t.from + t.to} style={{ paddingTop: 10, borderTop: '1px solid var(--border)', marginTop: 10 }}>
          <div className="bm" style={{ overflowWrap: 'anywhere' }}>{name(t.from)} {t.from === me ? 'pay' : 'pays'} {t.to === me ? 'you' : name(t.to)}</div>
          <b className="num bl">{rupees(t.amount)}</b>
          {settle && mine(t) && <div><button type="button" className="lk" aria-label={`Settle with ${name(other(t))}`} onClick={() => go(`/settle?person=${other(t)}&scope=${g.id}`)}>Settle<Icon n="chevron" s={18} /></button></div>}
          {settle && forThem(t) && <div><button type="button" className="lk" aria-label={`Record that ${name(t.from)} paid ${name(t.to)}`} onClick={() => go(`/settle?payer=${t.from}&person=${t.to}&scope=${g.id}`)}>Record<Icon n="chevron" s={18} /></button></div>}
        </li>
      ))}</ul>
    </section>
  );
}
