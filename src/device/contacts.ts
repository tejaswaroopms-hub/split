import { cell } from '../data/cell';
import { onForget, session } from '../data/core';
import { idb } from '../data/idb';

/** Contacts from Google, the phone or a file. They stay on this phone. Only fingerprints of emails are ever sent. */
export interface Contact { name: string; email?: string; /** Every email, best first. */ emails?: string[]; phone?: string; invited?: number }
export interface GooglePerson { names?: { displayName?: string }[]; emailAddresses?: { value?: string }[]; phoneNumbers?: { value?: string; canonicalForm?: string }[] }

export const cleanEmail = (email: string) => email.trim().toLowerCase();
const ROBOT = /(^|[._+-])(no-?reply|do-?not-?reply|notifications?|mailer-daemon|newsletter|unsubscribe|bounces?)([._+-]|@|$)|@(reply|notifications?)\./i;

/** Short and tidy: no robots, no repeats, not you, A to Z. */
export function tidy(people: { name?: string; emails: string[]; phone?: string }[], me = ''): Contact[] {
  const out = new Map<string, Contact>();
  for (const p of people) {
    const emails = [...new Set(p.emails.map(cleanEmail).filter(e => /^[^@\s]+@[^@\s]+$/.test(e) && !ROBOT.test(e)))];
    if (me && emails.includes(cleanEmail(me))) continue;
    const phone = p.phone?.trim() || undefined;
    const email = emails[0];
    if (!email && !phone) continue;
    const key = email ?? phone!.replace(/\D/g, '').slice(-10);
    const had = out.get(key);
    if (had) { had.phone ??= phone; had.emails = [...new Set([...(had.emails ?? []), ...emails])]; }
    else out.set(key, { name: p.name?.trim() || email?.split('@')[0] || phone!, email, ...(emails.length ? { emails } : {}), phone });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const readPeople = (people: GooglePerson[], me: string) =>
  tidy(people.map(p => ({ name: p.names?.[0]?.displayName, emails: (p.emailAddresses ?? []).map(e => e.value ?? ''), phone: p.phoneNumbers?.[0]?.canonicalForm ?? p.phoneNumbers?.[0]?.value })), me);

/** A .vcf file, versions 2.1 to 4, as phones and mail apps write it. */
export function readVcf(text: string, me = ''): Contact[] {
  const lines: string[] = [];
  for (const l of text.replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    const last = lines[lines.length - 1];
    // Old phones end a line with = and go on with the next one. Newer ones start the next line with a space.
    if (last?.endsWith('=') && /^[^:]*QUOTED-PRINTABLE/i.test(last)) lines[lines.length - 1] = last.slice(0, -1) + l.trimStart();
    else if (last !== undefined && /^[ \t]/.test(l)) lines[lines.length - 1] += l.slice(1);
    else lines.push(l);
  }
  const people: { name?: string; emails: string[]; phone?: string }[] = [];
  let now: { name?: string; other?: string; emails: string[]; phone?: string } | null = null;
  for (const line of lines) {
    const at = line.indexOf(':');
    if (at < 0) continue;
    const [label, ...options] = line.slice(0, at).split(';');
    // "item1.EMAIL" is the same as "EMAIL".
    const what = label.replace(/^[\w-]+\./, '').trim().toUpperCase();
    let value = line.slice(at + 1);
    if (options.some(o => /QUOTED-PRINTABLE/i.test(o))) value = fromQuoted(value, options.map(o => o.match(/^CHARSET=(.+)$/i)?.[1]).find(Boolean));
    const plain = (s: string) => s.replace(/\\n/gi, ' ').replace(/\\([,;:\\])/g, '$1').trim();
    if (what === 'BEGIN') now = { emails: [] };
    else if (!now) continue;
    else if (what === 'END') {
      people.push({ name: now.name || now.other, emails: now.emails, phone: now.phone });
      now = null;
    } else if (what === 'FN') now.name ||= plain(value);
    else if (what === 'N') {
      // Family;Given;Middle;Before;After
      const [family = '', given = '', middle = ''] = value.split(/(?<!\\);/).map(plain);
      now.other ||= [given, middle, family].filter(Boolean).join(' ');
    } else if (what === 'EMAIL') now.emails.push(plain(value).replace(/^mailto:/i, ''));
    else if (what === 'TEL') now.phone ||= plain(value).replace(/^tel:/i, '');
  }
  return tidy(people, me);
}
function fromQuoted(s: string, charset = 'utf-8') {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const hex = s[i] === '=' && s.slice(i + 1, i + 3).match(/^[0-9a-f]{2}$/i);
    if (hex) { bytes.push(parseInt(hex[0], 16)); i += 2; } else bytes.push(...new TextEncoder().encode(s[i]));
  }
  try { return new TextDecoder(charset).decode(new Uint8Array(bytes)); } catch { return new TextDecoder().decode(new Uint8Array(bytes)); }
}

interface Picker { select: (what: string[], o: { multiple: boolean }) => Promise<{ name?: string[]; email?: string[]; tel?: string[] }[]> }
const picker = () => (navigator as { contacts?: Picker }).contacts;
/** Chrome on Android can show the phone's own contact list. */
export const canPickContacts = () => 'ContactsManager' in globalThis && !!picker();
/** Call from a tap. Split only receives the people chosen. */
export async function pickContacts(): Promise<Contact[]> {
  const list = await picker()!.select(['name', 'email', 'tel'], { multiple: true });
  return tidy(list.map(c => ({ name: c.name?.[0], emails: c.email ?? [], phone: c.tel?.[0] })));
}
export const readContactFile = async (file: File, me?: string) => readVcf(await file.text(), me);

/** SHA-256 of the email, the same as the server makes. */
export async function fingerprint(email: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(cleanEmail(email)));
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- the saved list ---------- */
interface Book { at: number; list: Contact[] }
const book = cell<Book | null>(null);
let loading: Promise<void> | null = null;
/** Wait for this before adding people, so the saved list is added to and not replaced. */
export const loadBook = () => (loading ??= (async () => {
  const had = await idb.get<Book>('kv', 'contacts').catch(() => undefined);
  if (had && !book.get()) book.set(had);
})());
const put = (b: Book | null) => {
  book.set(b);
  void (b ? idb.put('kv', 'contacts', b) : idb.del('kv', 'contacts')).catch(() => {});
};
export function useContacts(): Book | null {
  if (['in', 'setup'].includes(session.get().state)) void loadBook();
  return book.use();
}
const same = (a: Contact, b: Contact) => (a.email ? a.email === b.email : !b.email && a.phone === b.phone);
/** Adds new people and updates known ones. Remembers who was invited. */
export function saveContacts(list: Contact[]): Contact[] {
  const old = book.get()?.list ?? [];
  const merged = [...list.map(c => ({ ...c, invited: c.invited ?? old.find(o => same(o, c))?.invited })), ...old.filter(o => !list.some(c => same(o, c)))].sort((a, b) => a.name.localeCompare(b.name));
  put({ at: Date.now(), list: merged });
  return merged;
}
export const markInvited = (c: Contact) => { const b = book.get(); if (b) put({ ...b, list: b.list.map(x => (same(x, c) ? { ...x, invited: Date.now() } : x)) }); };
export const forgetContacts = () => put(null);
onForget(() => { loading = null; book.set(null); });
