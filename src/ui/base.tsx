import { useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { useMemo, type CSSProperties } from 'react';
import icons from '../design/icons.json';
import { ill, type IllName } from '../design/illustrations';

/* ---------- motion and touch ---------- */

export { m };
export const EASE = [0.2, 0, 0, 1] as const;
export const SPRING = { type: 'spring', stiffness: 420, damping: 34 } as const;
export const POP = { type: 'spring', stiffness: 520, damping: 22 } as const;

const buzz = (p: number | number[]) => { if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(p); };
export const haptic = {
  tap: () => buzz(8),
  pick: () => buzz(5),
  success: () => buzz([12, 60, 24]),
  warn: () => buzz([20, 50, 20]),
  error: () => buzz([30, 40, 30, 40, 30]),
};

export const count = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** Words for a failed call. Messages from the server are already plain words; anything else is not for people to read. */
export const explain = (e: unknown) => {
  const x = e as { code?: unknown; message?: string } | undefined;
  return typeof x?.code === 'string' && x.message ? x.message : 'That did not work. Try again';
};

/* ---------- pictures ---------- */

export type IconName = keyof typeof icons;
export const Icon = ({ n, s, style }: { n: IconName; s?: number; style?: CSSProperties }) => (
  <svg className="ic" viewBox="0 0 256 256" aria-hidden="true" style={s ? { width: s, height: s, ...style } : style} dangerouslySetInnerHTML={{ __html: icons[n] }} />
);

export function Illo({ n, float = false }: { n: IllName; float?: boolean }) {
  const html = useMemo(() => ill(n), [n]);
  const still = useReducedMotion();
  return (
    <m.div style={{ width: '100%' }} initial={{ scale: 0.86, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={POP}>
      <m.div animate={float && !still ? { y: [0, -6, 0] } : undefined} transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }} dangerouslySetInnerHTML={{ __html: html }} />
    </m.div>
  );
}
