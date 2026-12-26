import { useEffect, useState } from 'react';
import { EASE, m, POP } from './base';

/** The mark tears in two like a shared bill, joins again, and the name rolls out. */
export function Splash() {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 5000); return () => clearTimeout(t); }, []);
  const half = (side: 'l' | 'r') => ({
    initial: { x: 0, rotate: 0, opacity: 0, scale: 0.6 },
    animate: { opacity: 1, scale: 1, x: [0, side === 'l' ? -16 : 16, 0], rotate: [0, side === 'l' ? -9 : 9, 0] },
    transition: { opacity: { duration: 0.15 }, scale: POP, x: { delay: 0.2, duration: 0.5, times: [0, 0.4, 1], ease: EASE }, rotate: { delay: 0.2, duration: 0.5, times: [0, 0.4, 1], ease: EASE } },
  });
  return (
    <m.div className="splash" role="status" exit={{ opacity: 0, scale: 1.04 }} transition={{ duration: 0.25 }}>
      <span className="sr">Split is opening</span>
      <div aria-hidden="true" style={{ position: 'relative', width: 76, height: 84 }}>
        {(['l', 'r'] as const).map(s => <m.div key={s} {...half(s)} style={{ position: 'absolute', inset: 0, clipPath: s === 'l' ? 'inset(0 50% 0 0)' : 'inset(0 0 0 50%)', transformOrigin: '50% 100%' }}><div className="mark edge">s</div></m.div>)}
      </div>
      <div className="word" aria-hidden="true" style={{ overflow: 'hidden' }}>{[...'split'].map((c, i) => <m.span key={i} initial={{ y: '110%' }} animate={{ y: 0 }} transition={{ delay: 0.35 + i * 0.04, duration: 0.38, ease: EASE }}>{c}</m.span>)}</div>
      <div className="bar" aria-hidden="true"><m.i initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ delay: 0.1, duration: 0.85, ease: EASE }} /></div>
      <p className="bm" style={{ minHeight: 20 }}>{slow ? 'Still connecting' : ''}</p>
    </m.div>
  );
}
