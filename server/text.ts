import { z } from 'zod';

const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
/** Joiners that Indian languages and emoji need. Other hidden characters could disguise a name. */
const keep = (c: string) => (c === '\u200c' || c === '\u200d' ? c : ' ');

/** One tidy line of text. */
export const cleanName = (s: string) => s.normalize('NFC').replace(HIDDEN, keep).replace(/\s+/g, ' ').trim();
/** The same, but line breaks stay. For reasons and notes. */
export const cleanText = (s: string) => s.normalize('NFC').split(/\r?\n/).map(l => cleanName(l)).join('\n').trim();
/** Shortens without cutting an emoji in half. */
export const clip = (s: string, max: number) => [...s].slice(0, max).join('').trim();

/** For alerts: the start of a longer text, with … when something is left out. */
export const short = (s: string, max = 140) => ([...s].length > max ? clip(s, max - 1) + '…' : s);

export const personName = z.string().transform(cleanName).pipe(z.string().regex(/[\p{L}\p{N}\p{S}\p{P}]/u, 'Enter a name').max(60, 'Use 60 letters or fewer'));
