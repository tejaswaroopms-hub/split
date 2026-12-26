import { useMemo } from 'react';
import type { ActivityItem, Snapshot } from '../../shared/api';
import { rupees } from '../../shared/money/format';
import { balancesWith, scopeNets, totals } from '../../shared/money/ledger';
import { sum } from '../../shared/money/split';
import type { Paise } from '../../shared/money/types';
import { useBillsWithWaiting, useSnapshot } from '../data/hooks';
import { go } from '../nav';
import { category, groupType } from '../ui/categories';
import { Avatar, Avatars, Balance, Btn, count, D3Banner, Head, Icon, IconBtn, m, Rise, Skeleton, Tiles, type IconName } from '../ui/kit';
import { Bars, Big, BillRow, bookOf, isHere, monthTitle, PersonRow, typeName, useWho } from './parts/groups-bits';

export default function Home() {
  const s = useSnapshot();
  if (!s) return <div className="pad" style={{ paddingTop: 24 }}><Skeleton kind="page" /></div>;
  return <HomeOf s={s} />;
}

const hello = () => { const h = new Date().getHours(); return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const bySize = (a: Paise, b: Paise) => Math.abs(b) - Math.abs(a);

function HomeOf({ s }: { s: Snapshot }) {
  const { me, name } = useWho();
  const { t, people, groups } = useMemo(() => {
    const book = bookOf(s);
    const with_ = balancesWith(book, s.me.personId);
    return {
      t: totals(book, s.me.personId),
      people: s.people.filter(p => with_[p.id] || (p.kind !== 'deleted' && !p.blocked)).map(p => ({ p, v: with_[p.id] ?? 0 })).sort((a, b) => bySize(a.v, b.v)),
      groups: s.groups.filter(g => !g.archived && !g.deleted).map(g => ({ g, v: scopeNets(book, g.id)[s.me.personId] ?? 0 })).sort((a, b) => bySize(a.v, b.v)),
    };
  }, [s]);
  const bills = useBillsWithWaiting(s.recentBills);
  const groupName = (id: string | null) => (id ? s.groups.find(g => g.id === id)?.name : undefined);
  const fresh = !bills.length && !s.groups.length;
  const month = s.month;
  return (
    <div className="pad stack s6" style={{ paddingTop: 12 }}>
      <div className="row">
        <button type="button" aria-label="Your profile" style={{ width: 48, height: 48, display: 'grid', placeItems: 'center', flex: 'none' }} onClick={() => go('/profile')}><Avatar who={{ ...s.me, kind: 'user' }} /></button>
        <div className="grow"><span className="mu" style={{ display: 'block' }}>{hello()}</span><h1 className="t4 cut">{s.me.name}</h1></div>
        <IconBtn n="bell" label="Activity" badge={s.actions.length} onClick={() => go('/activity')} />
      </div>

      <Rise className="hero">
        <div>
          <div className="l">{t.net > 0 ? 'In total, you are owed' : t.net < 0 ? 'In total, you owe' : t.owed ? 'What you owe and are owed is the same' : 'You are all settled up'}</div>
          <Big v={t.net} />
        </div>
        <div className="div" />
        <div className="row wrap" style={{ gap: '8px 24px' }}>
          <div style={{ flex: '1 0 auto' }}><div className="l">You are owed</div><b className="t3 num">{rupees(t.owed)}</b></div>
          <div style={{ flex: '1 0 auto' }}><div className="l">You owe</div><b className="t3 num">{rupees(t.owe)}</b></div>
        </div>
      </Rise>

      <Apart s={s} />
      <Rise i={1}><Tiles label="Shortcuts" items={[{ id: '/add', label: 'Add bill', d3: 'add-bill' }, { id: '/receipt', label: 'Scan bill', d3: 'scan-bill' }, { id: '/settle', label: 'Settle up', d3: 'pay' }, { id: '/new-group', label: 'New group', d3: 'group' }]} onPick={go} /></Rise>
      {fresh && <Rise i={2}><FirstSteps friends={s.people.length} /></Rise>}
      <Actions items={s.actions} name={name} />

      {people.length > 0 && (
        <Rise i={2} className="stack s2">
          <Head action="See all" onAction={() => go('/splits?tab=people')}>People</Head>
          <div className="lst">{people.slice(0, 5).map(({ p, v }) => <PersonRow key={p.id} p={p} v={v} />)}</div>
        </Rise>
      )}

      {groups.length > 0 && (
        <Rise i={3} className="stack s2">
          <Head action="See all" onAction={() => go('/splits')}>Groups</Head>
          <div className="scroll-x">
            {groups.slice(0, 8).map(({ g, v }) => {
              const here = g.members.filter(isHere);
              return (
                <m.button key={g.id} type="button" className="card gcard" style={{ gridTemplateColumns: 'minmax(0, 1fr)' }} whileTap={{ scale: 0.97 }} onClick={() => go('/group/' + g.id)}>
                  <span className="row between"><span className="lead"><Icon n={groupType(g.type).icon} /></span><Avatars people={here.filter(x => x.id !== me).map(x => s.people.find(p => p.id === x.id) ?? { name: '?', color: 3 })} max={2} /></span>
                  <span><b className="t4 cut" style={{ display: 'block' }}>{g.name}</b><span className="mu cut" style={{ display: 'block' }}>{typeName(g.type)} · {count(here.length, 'member')}</span></span>
                  <span style={{ justifySelf: 'start' }}>{v || g.billCount ? <Balance v={v} them="you are owed" /> : <span className="mu">No bills yet</span>}</span>
                </m.button>
              );
            })}
          </div>
        </Rise>
      )}

      {bills.length > 0 && <Rise i={4} className="stack s2"><Head>Recent bills</Head><div className="lst">{bills.slice(0, 6).map(b => <BillRow key={b.id} b={b} place={groupName(b.groupId)} />)}</div></Rise>}
      {!bills.length && !fresh && <D3Banner n="add-bill" title="No bills yet" cta="Add the first bill" onClick={() => go('/add')}>Type it in, or start from a UPI receipt.</D3Banner>}

      {month.bills > 0 && (
        <Rise i={5} className="card stack s4">
          <div><h2 className="t4">Spending in {monthTitle(month.month)}</h2><span className="mu">Your share of {count(month.bills, 'bill')}</span><div className="t2 num">{rupees(month.share)}</div></div>
          <Bars total={month.share} items={month.byCategory.filter(c => c.share).slice(0, 3).map(c => ({ id: c.category, ...pick(c.category), amount: c.share }))} />
          <Btn kind="b3" size="md" wide onClick={() => go('/insights')}>Open Insights</Btn>
        </Rise>
      )}
    </div>
  );
}
const pick = (id: string) => { const c = category(id); return { icon: c.icon, name: c.name }; };

/** Money that is not in the balance yet: payments nobody confirmed, and disputed shares. */
function Apart({ s }: { s: Snapshot }) {
  const me = s.me.personId;
  const [coming, going] = [sum(s.pending.filter(p => p.to === me).map(p => p.amount)), sum(s.pending.filter(p => p.from === me).map(p => p.amount))];
  const [owed, owe] = (['owed', 'owe'] as const).map(d => sum(s.disputed.filter(x => x.direction === d).map(x => x.amount)));
  const tile = (tone: string, icon: IconName, title: string, lines: string[]) => lines.length > 0 && (
    <button type="button" className={`tile ${tone}`} style={{ flex: '1 1 160px', width: 'auto', textAlign: 'left' }} onClick={() => go('/activity')}><Icon n={icon} /><span className="grow"><b>{title}</b>{lines.map(l => <small key={l} className="num" style={{ display: 'block' }}>{l}</small>)}</span></button>
  );
  const pending = tile('pend', 'clock', 'Pending', [coming && `${rupees(coming)} coming to you`, going && `${rupees(going)} from you`].filter(x => x !== 0) as string[]);
  const disputed = tile('disp', 'alert-circle', 'Disputed', [owed && `${rupees(owed)} owed to you`, owe && `${rupees(owe)} you owe`].filter(x => x !== 0) as string[]);
  if (!pending && !disputed) return null;
  return <Rise i={1} className="stack s2"><div className="row s2 wrap" style={{ alignItems: 'stretch' }}>{pending}{disputed}</div><p className="mu">Not in your balance until they are sorted out.</p></Rise>;
}

function Actions({ items, name }: { items: ActivityItem[]; name: (id: string) => string }) {
  if (!items.length) return null;
  return (
    <Rise i={2} className="stack s2">
      <Head action={items.length > 3 ? `See all ${items.length}` : 'Activity'} onAction={() => go('/activity')}>Needs your answer</Head>
      <div className="lst">{items.slice(0, 3).map(a => {
        const [icon, title, note, to] = asks(a, a.by ? name(a.by) : 'Someone');
        return <button key={a.id} type="button" className="li" onClick={() => go(to)}><span className="lead"><Icon n={icon} /></span><span className="tx"><b style={{ overflowWrap: 'anywhere' }}>{title}</b><small className="num">{note}</small></span><Icon n="chevron" s={18} /></button>;
      })}</div>
    </Rise>
  );
}
function asks({ kind, data, billId, paymentId, groupId }: ActivityItem, who: string): [IconName, string, string, string] {
  const title = String(data.title ?? 'a bill');
  const share = typeof data.share === 'number' ? `Your share is ${rupees(data.share)}` : 'Check your share';
  const bill = billId ? '/bill/' + billId : '/activity';
  switch (kind) {
    case 'bill-added': return ['receipt', `${who} added ${title}`, share, bill];
    case 'bill-edited': return ['edit', `${who} changed ${title}`, share, bill];
    case 'dispute': return ['alert-circle', `${who} does not agree with ${title}`, 'Read why, and answer', bill];
    case 'question': return ['help', `${who} has a question about ${title}`, 'Read it, and answer', bill];
    case 'dispute-resolved': return ['check-circle', `${title} is sorted out`, share, bill];
    case 'payment-asks': return ['wallet', `${who} recorded ${typeof data.amount === 'number' ? rupees(data.amount) : 'a payment'}`, 'Check that the money came', paymentId ? '/payment/' + paymentId : '/activity'];
    case 'group-invite': return ['users', `${who} invited you to ${data.title ?? 'a group'}`, 'Open it to join', groupId ? '/group/' + groupId : '/activity'];
    case 'access-asks': return ['user-plus', `${data.name || data.email || 'Someone'} wants to join Split`, 'Approve or refuse', '/access'];
    default: return ['bell', 'Something needs your answer', 'Open Activity to see it', '/activity'];
  }
}

/** For someone brand new: three things to do next, in any order. */
function FirstSteps({ friends }: { friends: number }) {
  const steps: [boolean, IconName, string, string, string][] = [
    [friends > 0, 'user-plus', friends > 0 ? `${count(friends, 'friend')} added` : 'Add a friend', 'A name is enough', '/splits?tab=people&add=1'],
    [false, 'users', 'Make a group', 'For a trip, a flat or an office lunch', '/new-group'],
    [false, 'receipt', 'Add your first bill', 'Type it in, or start from a receipt', '/add'],
  ];
  return (
    <section className="stack s2">
      <Head>Start here</Head>
      <div className="lst">{steps.map(([done, icon, title, note, to]) => (
        <button key={to} type="button" className="li" onClick={() => go(to)}>
          <span className="lead"><Icon n={done ? 'check' : icon} /></span><span className="tx"><b>{title}</b><small>{done ? 'Add more any time' : note}</small></span><Icon n="chevron" s={18} />
        </button>
      ))}</div>
    </section>
  );
}
