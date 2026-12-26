import { isoDate, toPaise } from '../money/format';
import type { Paise } from '../money/types';

/** Text rules only. Nothing here uses AI. */

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, lakh: 100000, lac: 100000, lakhs: 100000, crore: 10000000 };

function wordsToNumber(words: string[]): number | null {
  let total = 0;
  let current = 0;
  let seen = false;
  for (const w of words) {
    if (w in UNITS) {
      current += UNITS[w];
      seen = true;
    } else if (w === 'hundred') current = (current || 1) * 100;
    else if (w in SCALES) {
      total += (current || 1) * SCALES[w];
      current = 0;
    } else if (w !== 'and') return null;
  }
  return seen ? total + current : null;
}

/** "Rupees One Thousand Two Hundred Fifty and Fifty Paise Only" to 125050. */
export function amountInWords(text: string): Paise | null {
  const m = text.toLowerCase().replace(/[-\s]+/g, ' ').match(/rupees? ([a-z ]+?) only/);
  if (!m) return null;
  const words = m[1].trim().split(' ');
  if (words[words.length - 1] === 'paise') {
    words.pop();
    // The paise are the last number after "and".
    const cut = words.lastIndexOf('and');
    if (cut < 0) return null;
    const r = wordsToNumber(words.slice(0, cut));
    const p = wordsToNumber(words.slice(cut + 1));
    return r === null || p === null || p > 99 ? null : r * 100 + p;
  }
  const r = wordsToNumber(words);
  return r === null ? null : r * 100;
}

const MONEY = String.raw`(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;
const MARKED = new RegExp(String.raw`(?:₹|\brs\.?|\binr|[$€£¥])\s*${MONEY}(?![\d@])`, 'gi');

export const markedAmounts = (text: string): Paise[] =>
  [...text.matchAll(MARKED)].map(m => toPaise(m[1])).filter(v => v > 0);

/** Numbers alone on a line, which might be an amount whose ₹ was misread as a digit. */
export function loneNumbers(text: string): Paise[] {
  return text
    .split('\n')
    .map(l => l.trim().match(new RegExp(`^${MONEY}$`)))
    .filter(m => !!m && m[1].replace(/\D/g, '').length < 9)
    .map(m => toPaise(m![1]))
    .filter(v => v > 0);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function findDate(text: string): string | null {
  const make = (d: string, m: number, y: string) => {
    const year = Number(y.length === 2 ? '20' + y : y);
    const date = new Date(year, m, Number(d));
    const sane = date.getDate() === Number(d) && year > 2015 && date.getTime() < Date.now() + 2 * 86400000;
    return sane ? isoDate(date) : null;
  };
  const word = MONTHS.join('|');
  let m = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[ -](${word})[a-z]*[ ,-]*(\\d{4}|\\d{2})\\b`, 'i'));
  if (m) return make(m[1], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), m[3]);
  m = text.match(new RegExp(`\\b(${word})[a-z]* (\\d{1,2}),? (\\d{4})\\b`, 'i'));
  if (m) return make(m[2], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), m[3]);
  m = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
  if (m) return make(m[1], Number(m[2]) - 1, m[3]);
  return null;
}

/** UPI reference: 12 digits. A labelled one wins over any other 12 digit number. */
export function findRef(text: string): string | null {
  const flat = text.replace(/\n/g, ' ');
  const labelled = flat.match(/(?:utr|upi (?:transaction|txn|ref(?:erence)?)(?: ?(?:id|no|number))?|ref(?:erence)?(?: ?(?:id|no|number)))\W{0,4}(\d{12})\b/i);
  if (labelled) return labelled[1];
  const any = flat.match(/(?<![\d+])\d{12}(?!\d)/);
  return any ? any[0] : null;
}

const cleanName = (s: string) =>
  s.replace(/\(.*$/, '').replace(/(?:₹|rs\.?|[$€£¥])\s*[\d,.]+$/i, '').replace(/\s+[\d,.]+$/, '').replace(/[^\p{L}\p{N} .&'-]/gu, '').trim();
const looksLikeName = (s: string) => /\p{L}{2}/u.test(s) && !/@|\d{5}|successful|completed|transaction|bank account|debited|credited/i.test(s);

export interface Payee {
  name: string;
  direction: 'sent' | 'received';
}

export function findPayee(text: string): Payee | null {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const after = (label: RegExp) => {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(label);
      if (!m) continue;
      const rest = lines[i].slice(m[0].length);
      const name = cleanName(rest || lines[i + 1] || '');
      if (name && looksLikeName(rest || lines[i + 1] || '')) return name;
    }
    return null;
  };
  const received = after(/^(?:received from|money received from)\b:?\s*/i);
  if (received) return { name: tidy(received), direction: 'received' };
  // Google Pay puts "From Meera" as the heading when money came in, "To Asha" when it went out.
  const first = lines.slice(0, 3).find(l => /^(to|from)\b/i.test(l));
  if (first && /^from\b/i.test(first)) {
    const name = cleanName(first.replace(/^from\b:?\s*/i, ''));
    if (name) return { name: tidy(name), direction: 'received' };
  }
  const sent = after(/^(?:paid to|sent to|payment to|to)\b:?\s*/i);
  return sent ? { name: tidy(sent), direction: 'sent' } : null;
}

/** The reader often sees a capital I as a small l: 'Meera lyer' is Meera Iyer. */
const tidy = (s: string) => ((s = /\p{Lu}/u.test(s) ? s.replace(/(^|\s)l(?=\p{Ll})/gu, '$1I') : s) === s.toUpperCase() ? s.toLowerCase().replace(/(^|\s)\p{L}/gu, c => c.toUpperCase()) : s).slice(0, 40);

export const looksUnfinished = (text: string) =>
  /\b(failed|declined|processing|pending|unsuccessful|cancelled)\b/i.test(text) && !/\b(completed|successful(?:ly)?|success)\b/i.test(text);

export interface ReceiptFacts {
  amount: Paise | null;
  /** True when two separate readings of the amount agree. */
  sure: boolean;
  /** Other amounts seen, for one-tap correction. */
  others: Paise[];
  date: string | null;
  payee: Payee | null;
  ref: string | null;
  unfinished: boolean;
  link: string | null;
}

/** `rupeeHits` are digits read straight after a ₹ shape, biggest text first. */
export function readFacts(text: string, rupeeHits: Paise[] = []): ReceiptFacts {
  const words = amountInWords(text);
  const marked = markedAmounts(text);
  const lone = loneNumbers(text);
  const amount = words ?? rupeeHits[0] ?? marked[0] ?? lone[0] ?? null;
  const votes = [words, ...rupeeHits, ...marked].filter(v => v === amount).length;
  // When only a bare number was found its first digit may really be a ₹ sign.
  const trimmed = !words && !rupeeHits.length && !marked.length ? lone.map(v => Number(String(v).slice(1))) : [];
  const others = [...new Set([...rupeeHits, ...marked, ...trimmed, ...lone])].filter(v => v > 0 && v !== amount).slice(0, 3);
  return {
    amount,
    sure: votes >= 2,
    others,
    date: findDate(text),
    payee: findPayee(text),
    ref: findRef(text),
    unfinished: looksUnfinished(text),
    link: text.match(/https?:\/\/[^\s]+/)?.[0] ?? null,
  };
}
