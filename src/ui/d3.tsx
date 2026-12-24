import type { ReactNode } from 'react';
import { haptic, Icon, m, type IconName } from './base';

/** The 24 3D objects of Design System 6.1: for choosing a type, shortcuts and banners. Line icons do everything else. */
const files = import.meta.glob<string>('../design/d3/*.webp', { eager: true, import: 'default', query: '?url' });
const src = Object.fromEntries(Object.entries(files).map(([path, url]) => [path.split('/').pop()!.replace('.webp', ''), url]));

export type D3Name = 'split' | 'add-bill' | 'scan-bill' | 'pay' | 'money' | 'wallet' | 'group' | 'friends' | 'reminder' | 'insights' | 'secure' | 'paid' | 'food' | 'chai' | 'groceries' | 'auto-ride' | 'trip' | 'fuel' | 'rent' | 'electricity' | 'wifi' | 'movies' | 'gift' | 'shopping';
export const D3 = ({ n, s = 48 }: { n: D3Name; s?: number }) => <img className="d3" src={src[n]} width={s} height={s} alt="" draggable={false} decoding="async" />;

/** The object that goes with a bill category's line icon, if there is one. */
const FOR: Partial<Record<string, D3Name>> = { food: 'food', travel: 'trip', rent: 'rent', utilities: 'electricity', shopping: 'shopping', fun: 'movies', grocery: 'groceries', cab: 'auto-ride', gift: 'gift', chai: 'chai', fuel: 'fuel', wifi: 'wifi', other: 'money' };
export const d3For = (icon: string) => FOR[icon];

export interface Tile { id: string; label: string; d3?: D3Name; icon?: IconName }
/** Labelled 3D tiles. With `value` they are choices, without it they are shortcuts. */
export const Tiles = ({ items, value, cols = 4, onPick, label }: { items: Tile[]; value?: string; cols?: number; onPick: (id: string) => void; label?: string }) => (
  <div className="d3g" role="group" aria-label={label} style={{ ['--n' as string]: cols }}>
    {items.map(t => (
      <m.button key={t.id} type="button" className={`d3t ${t.id === value ? 'on' : ''}`} aria-pressed={value === undefined ? undefined : t.id === value} whileTap={{ scale: 0.94 }} onClick={() => { haptic.pick(); onPick(t.id); }}>
        <span>{t.d3 ? <D3 n={t.d3} /> : <Icon n={t.icon ?? 'other'} s={30} />}</span>{t.label}
      </m.button>
    ))}
  </div>
);
export const D3Banner = ({ n, title, children, cta, onClick }: { n: D3Name; title: string; children: ReactNode; cta: string; onClick: () => void }) => (
  <m.button type="button" className="d3b" whileTap={{ scale: 0.98 }} onClick={() => { haptic.tap(); onClick(); }}><span className="tx"><b>{title}</b><small>{children}</small><u>{cta}</u></span><D3 n={n} s={84} /></m.button>
);
