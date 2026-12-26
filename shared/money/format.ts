import type { Paise } from './types';

const whole = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const exact = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ₹2,350, or ₹2,350.50 when there are paise. Never hides money. */
export const rupees = (p: Paise) => '₹' + (p % 100 === 0 ? whole : exact).format(Math.abs(p) / 100);
/** Always two decimals, for detail screens. */
export const rupeesExact = (p: Paise) => '₹' + exact.format(Math.abs(p) / 100);

/** "1234.5" to 123450. Reads digits directly so decimals never pick up floating point errors. */
export function toPaise(text: string): Paise {
  const m = text.replace(/[,₹\s]/g, '').match(/^(\d*)(?:\.(\d{0,2})\d*)?$/);
  if (!m || (!m[1] && !m[2])) return 0;
  return Number(m[1] || 0) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

export const fromPaise = (p: Paise) => {
  const r = Math.floor(p / 100);
  const c = p % 100;
  return c ? `${r}.${String(c).padStart(2, '0')}` : String(r);
};

/** Group a half-typed amount the Indian way: "123456.5" to "1,23,456.5". */
export function groupTyped(text: string) {
  const [r, d] = text.split('.');
  return whole.format(Number(r || 0)) + (d === undefined ? '' : '.' + d);
}

export const MAX_PAISE = 9999999_00;

export const today = () => isoDate(new Date());
export function isoDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const parseDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const short = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
const long = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });

export function niceDate(iso: string) {
  const d = parseDate(iso);
  const days = Math.round((parseDate(today()).getTime() - d.getTime()) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days === -1) return 'Tomorrow';
  return (d.getFullYear() === new Date().getFullYear() ? short : long).format(d);
}
export const fullDate = (iso: string) => long.format(parseDate(iso));
export const stamp = (at: number) => `${niceDate(isoDate(new Date(at)))}, ${clock.format(at)}`;
