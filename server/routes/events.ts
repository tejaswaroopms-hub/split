import { z } from 'zod';
import { db } from '../db';
import { limit } from '../limits';
import { post, type Route } from '../router';
import { clip } from '../text';

/** Everything the app may count. A new name has to be added here first. */
const NAMES = [
  'crash', 'save-failed', 'slow', 'opened', 'installed', 'setup-done', 'share-received', 'receipt-read', 'receipt-read-failed', 'receipt-corrected',
  'receipt-correct', 'bill-sent-later', 'link-opened', 'invite-sent', 'alerts-on', 'contacts-read', 'contacts-refused', 'export', 'offline',
] as const;
const KEYS = ['screen', 'where', 'message', 'code', 'ms', 'app', 'browser', 'os', 'version', 'count', 'ok', 'online'] as const;

/** Crash messages can repeat what someone typed, so anything that looks personal is taken out. */
export const scrub = (s: string) => clip(
  s.slice(0, 1000)
    .replace(/[\p{Cc}\p{Cs}]/gu, ' ')
    .replace(/(["'`“‘])[^"'`”’]*["'`”’]/g, '…')
    .replace(/[?#]\S*/g, '')
    .replace(/\S+@\S*/g, '…')
    .replace(/(₹|\brs\.?|\binr)\s*[\d.,]+/gi, '…')
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '…')
    .replace(/\d[\d\s,.-]{3,}\d/g, '…')
    .replace(/\s+/g, ' '),
  160,
);

const value = z.union([z.string(), z.number(), z.boolean()]);

export const routes: Route[] = [
  post('/events', { public: true, perMinute: 20, body: z.object({ name: z.enum(NAMES, 'Unknown event'), data: z.record(z.string(), z.unknown()).optional() }) }, async (_ctx, b) => {
    const data: Record<string, string | number | boolean> = {};
    for (const k of KEYS) {
      const v = value.safeParse(b.data?.[k]);
      if (!v.success) continue;
      if (typeof v.data === 'string') data[k] = scrub(v.data);
      else if (typeof v.data === 'boolean') data[k] = v.data;
      // Only counts and times may be numbers. Anything else could be an amount.
      else if (k === 'ms' || k === 'count') data[k] = Math.max(0, Math.min(Math.round(v.data), 600_000));
    }
    // Anyone can send these, so there is one limit for everybody together. More than this in a day is not useful anyway.
    try { await limit('events:all', 2000, 86_400); } catch { return {}; }
    await db.q('insert into app_events (name, data) values ($1, $2)', [b.name, data]);
    return {};
  }),
];
