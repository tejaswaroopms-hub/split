import { useEffect, useMemo, useState } from 'react';
import type { Bill, Group as GroupT, Payment, Snapshot } from '../../shared/api';
import { rupees } from '../../shared/money/format';
import { balancesWith, scopeNets } from '../../shared/money/ledger';
import { sum } from '../../shared/money/split';
import { joinGroup, restoreGroup, unarchiveGroup } from '../data/actions';
import { useBillsWithWaiting, usePages, useSave, useSnapshot } from '../data/hooks';
import { go, type ScreenProps } from '../nav';
import { category, groupType } from '../ui/categories';
import { Avatar, Avatars, Banner, Bar, Btn, count, Empty, ErrorState, haptic, Head, Icon, IconBtn, panelOf, Problem, Rise, Skeleton, Tabs, toast } from '../ui/kit';
import { Bars, Big, BillRow, bookOf, isHere, keepTab, Missing, MonthList, PaymentRow, typeName, useWho } from './parts/groups-bits';
import { GroupMenu, Members, type MenuOpen } from './parts/groups-members';

export default function Group({ id, query }: ScreenProps) {
  const s = useSnapshot();
  const g = s?.groups.find(x => x.id === id);
  if (!s) return <><Bar title="Group" /><div className="pad"><Skeleton kind="page" /></div></>;
  if (!g) return <><Bar title="Group" /><Missing title="Group not found" text="You may have left it, or the link is old." /></>;
  return <GroupOf s={s} g={g} start={query.get('tab')} />;
}

type Tab = 'bills' | 'members' | 'spending' | 'payments';
const TABS: [Tab, string][] = [['bills', 'Bills'], ['members', 'Members'], ['spending', 'Spending'], ['payments', 'Payments']];

function GroupOf({ s, g, start }: { s: Snapshot; g: GroupT; start: string | null }) {
  const { me, face, name } = useWho();
  const [tab, setTab] = useState<Tab>(TABS.find(t => t[0] === start)?.[0] ?? 'bills');
  const [open, setOpen] = useState<MenuOpen>('');
  const pick = (t: Tab) => { setTab(t); keepTab(`/group/${g.id}${t === 'bills' ? '' : '?tab=' + t}`); };
  const { mine, others } = useMemo(() => {
    const book = bookOf(s);
    return { mine: scopeNets(book, g.id)[s.me.personId] ?? 0, others: Object.entries(balancesWith(book, s.me.personId, g.id)).filter(([, v]) => v !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])) };
  }, [s, g.id]);
  const here = g.members.filter(isHere);
  const owner = g.ownerId === me;
  const invited = here.some(m => m.id === me && m.status === 'invited');
  const closed = g.archived || g.deleted;
  const words = mine > 0 ? 'You are owed' : mine < 0 ? 'You owe' : others.length ? 'What you owe and are owed is the same' : g.billCount ? 'You are settled up' : 'No bills yet';

  return (
    <>
      <Bar title={g.name} right={<IconBtn n="more" label="More" onClick={() => setOpen('menu')} />} />
      <div className="pad stack s6" style={{ paddingBottom: 32 }}>
        {invited && !g.deleted && <Join g={g} by={name(g.ownerId)} onNo={() => setOpen('leave')} />}
        {closed && <Back g={g} owner={owner} />}
        <Rise className="hero orb">
          <div className="row"><span className="lead"><Icon n={groupType(g.type).icon} /></span><span className="grow"><b className="t4 cut" style={{ display: 'block' }}>{typeName(g.type)}</b><span className="l num" style={{ display: 'block' }}>{count(here.length, 'member')}</span><span className="l num" style={{ display: 'block' }}>{rupees(g.spent)} spent</span></span><Avatars people={here.filter(m => m.id !== me).map(m => face(m.id))} max={2} /></div>
          {g.about && <p className="bm" style={{ overflowWrap: 'anywhere' }}>{g.about}</p>}
          <div><div className="l">{words}</div><Big v={mine} /></div>
          {!closed && !invited && <div className="pair"><Btn kind="bw" size="md" icon="plus" wide onClick={() => go('/add?group=' + g.id)}>Add bill</Btn><Btn kind="bg" size="md" icon="split" wide onClick={() => go(`/group/${g.id}/simplify`)}>Simplify</Btn></div>}
        </Rise>

        {others.length > 0 && (
          <section className="stack s2">
            <Head>Your balances here</Head>
            <div className="lst">{others.map(([p, v]) => (
              <div key={p} className="li" style={{ paddingBlock: 6 }}>
                <Avatar who={face(p)} /><span className="tx"><b className="cut">{name(p)}</b><small className={`num ${v > 0 ? 'tx-o' : 'tx-w'}`}>{v > 0 ? 'Owes you' : 'You owe'} {rupees(v)}</small></span>
                <Btn kind="b3" size="sm" label={`Settle with ${name(p)}`} onClick={() => go(`/settle?person=${p}&scope=${g.id}`)}>Settle</Btn>
              </div>
            ))}</div>
          </section>
        )}

        <div className="stack s4">
          <Tabs id="group" label="Group" value={tab} onChange={pick} options={TABS} />
          <div {...panelOf('group', tab)}><Rise key={tab}>{tab === 'bills' ? <Bills g={g} quiet={closed || invited} /> : tab === 'members' ? <Members s={s} g={g} owner={owner} /> : tab === 'spending' ? <Spending g={g} quiet={closed || invited} /> : <Payments g={g} quiet={closed || invited} />}</Rise></div>
        </div>
      </div>
      <GroupMenu s={s} g={g} owner={owner} open={open} setOpen={setOpen} onMembers={() => { setOpen(''); pick('members'); }} />
    </>
  );
}

/* ---------- messages at the top ---------- */

function Join({ g, by, onNo }: { g: GroupT; by: string; onNo: () => void }) {
  const save = useSave(joinGroup);
  const join = async () => { if (await save.run({ groupId: g.id })) { haptic.success(); toast(`You joined ${g.name}`, { icon: 'check-circle' }); } else haptic.error(); };
  return (
    <section className="card stack">
      <div><h2 className="t4">Join this group?</h2><p className="lede">{by} added you. You can already see its bills.</p></div>
      <Problem error={save.error} />
      <div className="pair"><Btn kind="b3" size="md" wide disabled={save.busy} onClick={onNo}>No thanks</Btn><Btn size="md" wide busy={save.busy} onClick={() => void join()}>Join</Btn></div>
    </section>
  );
}

function Back({ g, owner }: { g: GroupT; owner: boolean }) {
  const save = useSave(g.deleted ? restoreGroup : unarchiveGroup);
  const bring = async () => { if (await save.run({ groupId: g.id })) { haptic.success(); toast('The group is back', { icon: 'check-circle' }); } else haptic.error(); };
  return (
    <div className="stack s2">
      <Banner tone="info" icon={g.deleted ? 'trash' : 'archive'} title={g.deleted ? 'This group was deleted' : 'This group is archived'} action={owner && <Btn kind="" size="sm" busy={save.busy} onClick={() => void bring()}>{g.deleted ? 'Restore' : 'Bring back'}</Btn>}>
        {g.deleted ? 'Its bills are kept.' : 'Balances still count.'}{!owner && ' Only the owner can bring it back.'}
      </Banner>
      <Problem error={save.error} />
    </div>
  );
}

/* ---------- tabs ---------- */

const billsPath = (g: GroupT) => `/bills?scope=${g.id}`;
function Bills({ g, quiet }: { g: GroupT; /** Archived, deleted or not joined yet: nothing to add here. */ quiet: boolean }) {
  const q = usePages<Bill>(billsPath(g));
  const items = useBillsWithWaiting(q.items, { groupId: g.id });
  return <MonthList q={q} items={items} older="Show older bills" row={b => <BillRow b={b} />}
    empty={<Empty art="bill" title="No bills yet" text={quiet ? 'Nothing has been added to this group.' : 'Add the first one, or start from a UPI receipt.'} action={!quiet && <Btn kind="b3" size="md" icon="scan" onClick={() => go('/receipt?group=' + g.id)}>Start from a receipt</Btn>} />} />;
}

function Payments({ g, quiet }: { g: GroupT; quiet: boolean }) {
  const q = usePages<Payment>(`/payments?group=${g.id}`);
  return <MonthList q={q} older="Show older payments" row={p => <PaymentRow p={p} scope={g.id} />} empty={<Empty icon="wallet" title="No payments yet" text="When someone pays another member back, it shows here." action={!quiet && <Btn kind="b3" size="md" icon="split" onClick={() => go(`/group/${g.id}/simplify`)}>See who pays whom</Btn>} />} />;
}

/** Adds up every bill of the group, so it first loads all of them. Payments are never spending. */
function Spending({ g, quiet }: { g: GroupT; quiet: boolean }) {
  const q = usePages<Bill>(billsPath(g));
  useEffect(() => { if (q.more && !q.loading && !q.error) void q.loadMore(); }, [q]);
  if (q.error) return <ErrorState error={q.error} busy={q.loading} onRetry={() => void q.reload()} />;
  if (q.more || (q.loading && !q.items.length)) return <Skeleton kind="text" n={5} />;
  const bills = q.items.filter(b => b.status === 'active');
  if (!bills.length) return <Empty icon="pie" title="Nothing spent yet" text="Bills in this group are added up here." action={!quiet && <Btn kind="b3" size="md" icon="plus" onClick={() => go('/add?group=' + g.id)}>Add a bill</Btn>} />;
  const total = sum(bills.map(b => b.total));
  const items = [...new Set(bills.map(b => b.category))].map(id => {
    const own = bills.filter(b => b.category === id);
    return { id, icon: category(id).icon, name: category(id).name, amount: sum(own.map(b => b.total)), note: count(own.length, 'bill') };
  }).sort((a, b) => b.amount - a.amount);
  return (
    <section className="card stack s4">
      <div><h2 className="mu">Spent together</h2><b className="t2 num">{rupees(total)}</b></div>
      <Bars total={total} items={items} />
      <p className="mu">Payments between members are not spending, so they are not counted.</p>
    </section>
  );
}
