import { rupees } from '../../shared/money/format';
import { exportUrl } from '../data/actions';
import { useSnapshot, useSync } from '../data/hooks';
import { go } from '../nav';
import { category } from '../ui/categories';
import { Btn, count, D3, Empty, Head, Icon, Rise, Skeleton } from '../ui/kit';
import { Bars, Big, monthTitle } from './parts/groups-bits';

/** This month only: your share and the full total, by category. Payments are never spending. */
export default function Insights() {
  const s = useSnapshot();
  const { online } = useSync();
  if (!s) return <div className="pad" style={{ paddingTop: 24 }}><Skeleton kind="page" /></div>;
  const { month, share, total, bills, byCategory } = s.month;
  const csv = <><span className="lead"><Icon n="download" /></span><span className="tx"><b>Download as CSV</b><small>{online ? 'All your bills and payments, for any spreadsheet' : 'Connect to the internet first'}</small></span></>;
  return (
    <div className="pad stack s6" style={{ paddingTop: 12 }}>
      <div><h1 className="t1">Insights</h1><p className="mu">{monthTitle(month)}</p></div>
      {bills === 0 ? <Empty art="bill" title="No spending this month" text="Bills dated this month are added up here." action={<Btn size="md" icon="plus" onClick={() => go('/add')}>Add bill</Btn>} /> : (
        <>
          <Rise className="hero">
            <div className="row between"><div className="grow"><div className="l">Your share this month</div><Big v={share} /></div><D3 n="insights" s={64} /></div>
            <div className="div" />
            <div className="l num">Of {rupees(total)} on {count(bills, 'bill')} you are part of</div>
          </Rise>
          <Rise i={1} className="card stack s4">
            <div><h2 className="t4">By category</h2><span className="mu">Percent of your share</span></div>
            <Bars total={share} items={[...byCategory].sort((a, b) => b.share - a.share || b.total - a.total).map(c => ({ id: c.category, icon: category(c.category).icon, name: category(c.category).name, amount: c.share, note: `Of ${rupees(c.total)} in total` }))} />
          </Rise>
          <p className="mu ctr">Payments between friends are not spending, so they are not counted.</p>
        </>
      )}
      <section className="stack s2">
        <Head>Your data</Head>
        <div className="lst">{online ? <a className="li" href={exportUrl} download style={{ color: 'inherit', textDecoration: 'none' }}>{csv}<Icon n="chevron" s={18} /></a> : <div className="li">{csv}</div>}</div>
      </section>
    </div>
  );
}
