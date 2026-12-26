import { backupStream } from '../db/backup';
import { sendAlerts } from './alerts';
import { findMismatches } from './balances';
import { keepBackups, saveBackup } from './backupStore';
import { config } from './config';
import { db, getPool, wrap, type Db } from './db';
import { removeFile } from './files';
import { emailHash } from './ids';
import { tell } from './notify';
import { transaction } from './transaction';

/** The nightly work: check every balance, make a copy, tidy up, and look at the free limits. Vercel starts it once a day. */

const KEEP_DAYS = 7;
const GB = 1024 ** 3;
/** What the free plans allow, and when to warn. */
const LIMITS = { database: GB, files: GB, uploads: 2000 };
const WARN_AT = 0.7;

/** Sees the whole database as it was at one moment, even while people are saving. */
async function snapshot<T>(run: (q: Db) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let broken = true;
  try {
    await client.query('begin isolation level repeatable read read only');
    const out = await run(wrap(client));
    await client.query('commit');
    broken = false;
    return out;
  } finally {
    client.release(broken);
  }
}

/** A message for the product owner, in Activity and on the phone. The same `code` is not sent again for `days` days. */
async function tellOwner(code: string, days: number, title: string, text: string) {
  const notes = await transaction(async tx => {
    // Two runs at the same time must not both send it.
    await tx.q("select pg_advisory_xact_lock(hashtextextended('nightly', 0))");
    const owners = await tx.q(
      `select person_id from users u where email_hash = any($1) and not exists (
         select 1 from activity a where a.person_id = u.person_id and a.kind = 'system' and a.data->>'code' = $2 and a.created_at > now() - $3 * interval '1 hour')`,
      // A little under whole days, because the job never starts at exactly the same second.
      [config.ownerEmails.map(emailHash), code, days * 24 - 4],
    );
    return tell(tx, owners.map(o => ({ to: o.person_id as string, kind: 'system' as const, data: { code, title, text } })));
  });
  await sendAlerts(null, notes).catch(() => {});
}

const log = (name: string, data: Record<string, unknown>) => db.q('insert into app_events (name, data) values ($1, $2)', [name, JSON.stringify(data)]);

/** Never repairs anything by itself: a wrong balance has a cause that someone must look at. */
async function check() {
  const wrong = await snapshot(findMismatches);
  if (wrong.length) {
    await log('balance-mismatch', { scopes: wrong.slice(0, 50) });
    await tellOwner('mismatch', 1, 'Some balances do not match', `The nightly check found ${wrong.length} place(s) where the saved balances differ from the bills. Nothing was changed.`);
  }
  return { mismatches: wrong.length };
}

async function backup() {
  const client = await getPool().connect();
  let broken = true;
  try {
    await saveBackup(backupStream(client));
    broken = false;
  } finally {
    client.release(broken);
  }
  // Older copies go only after the new one is safe.
  const kept = await keepBackups(KEEP_DAYS);
  return { copies: kept.length, bytes: kept[0].bytes };
}

const count = async (text: string, values: unknown[] = []) => (await db.q(`${text} returning 1`, values)).length;

/** Images first lose their link to the app, then the file goes, then the row says so (0 bytes). If one night stops halfway, the next one goes on. */
async function cleanImages() {
  await db.q("update receipts set removed_at = now() where bill_id is null and payment_id is null and removed_at is null and created_at < now() - interval '2 days'");
  const old = await db.q(
    `select id, path from receipts where bytes > 0 and removed_at is not null
       and ((bill_id is null and payment_id is null) or removed_at < now() - interval '30 days') order by removed_at limit 300`,
  );
  let gone = 0;
  let failed = 0;
  for (const r of old) {
    try {
      await removeFile(r.path);
      await db.q('update receipts set bytes = 0 where id = $1', [r.id]);
      gone++;
    } catch { failed++; }
  }
  // The rows stay a little longer, because this month's uploads are counted from them.
  await db.q("delete from receipts where bytes = 0 and created_at < now() - interval '40 days'");
  if (failed) throw Object.assign(new Error('some images could not be removed'), { code: 'image-remove' });
  return gone;
}

async function cleanup() {
  const removed = {
    sessions: await count("delete from sessions where least(ended_at, expires_at) < now() - interval '30 days'"),
    changes: await count("delete from changes where created_at < now() - interval '30 days'"),
    // A key ends with the length of its window in seconds.
    limits: await count("delete from rate_limits where key ~ '/[0-9]+$' and (bucket + 1) * substring(key from '/([0-9]+)$')::bigint < extract(epoch from now()) - 86400"),
    // Always from the start of someone's list, without gaps. A phone that is further behind then sees that its next line is gone, and loads everything again.
    updates: await count(`delete from feed_items f using (select person_id, max(rev) rev from feed_items where at < now() - interval '14 days' group by person_id) o where f.person_id = o.person_id and f.rev <= o.rev`),
    invites: await count("delete from invites where least(used_at, cancelled_at, expires_at) < now() - interval '60 days'"),
    links: await count("delete from links where least(cancelled_at, expires_at) < now() - interval '60 days'"),
    events: await count("delete from app_events where at < now() - case when name = 'month' then interval '2 years' else interval '90 days' end"),
  };
  return { ...removed, images: await cleanImages() };
}

const WHAT = { database: 'The database', files: 'The file store for receipts and backups', uploads: 'This month\'s file uploads' };

async function usage() {
  const u = (await db.one(
    `select pg_database_size(current_database()) database, (select coalesce(sum(bytes), 0) from receipts) images,
       (select count(*) from receipts where created_at >= date_trunc('month', now())) uploads, extract(day from now())::int today`,
  ))!;
  const backups = (await keepBackups(KEEP_DAYS)).reduce((n, b) => n + b.bytes, 0);
  // Each night also uses up to three: one new copy, and looking at the list twice.
  const used = { database: u.database as number, files: (u.images as number) + backups, uploads: (u.uploads as number) + 3 * u.today };
  const percent = Object.fromEntries(Object.entries(LIMITS).map(([k, max]) => [k, Math.round((used[k as keyof typeof used] / max) * 100)]));
  await log('usage', percent);
  for (const k of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    if (used[k] >= LIMITS[k] * WARN_AT) await tellOwner(`limit-${k}`, 7, 'A free limit is getting close', `${WHAT[k]} is at ${percent[k]}% of the free plan. At 100% that service stops until there is room again.`);
  }
  return percent;
}

/** Saves that failed on the server since yesterday. Only how many: never what was in them. */
async function failures() {
  const { n } = (await db.one("select count(*) n from app_events where name = 'save-failed' and data ? 'route' and at > now() - interval '1 day'"))!;
  if (n) await tellOwner('save-failed', 1, 'Some saves failed', `${n} save(s) did not work since yesterday. The app told those people to try again.`);
  return { saves: n as number };
}

/**
 * How well Split works for its people, once every 30 days and only as counts. It runs before old links and invites are removed.
 * The product owner reads it in Activity.
 */
async function month() {
  if (await db.one("select 1 from app_events where name = 'month' and at > now() - interval '30 days' + interval '4 hours' limit 1")) return 'not today';
  const c = (await db.one(
    `with since as (select now() - interval '30 days' t),
       used as (select g.id from groups g where g.deleted_at is null and exists (select 1 from bills b where b.group_id = g.id and b.status = 'active')),
       fresh as (select u.created_at, (select min(b.created_at) from bills b where b.created_by = u.person_id) first from users u, since where u.created_at > t and u.created_at < now() - interval '1 day'),
       paid as (select p.created_at, p.decided_at, p.status from payments p, since where p.created_at > t and p.status <> 'cancelled' and (p.created_at < now() - interval '3 days' or p.status = 'confirmed')),
       argued as (select d.state, d.resolved_at - d.opened_at took from disputes d, since where d.kind = 'dispute' and d.opened_at > t)
     select (select count(*) from used) groups, (select count(*) from used where not exists (select 1 from balances b where b.scope = used.id::text and b.amount <> 0)) groups_settled,
       (select count(*) from fresh) joined, (select count(*) from fresh where first < created_at + interval '1 day') joined_with_bill,
       (select count(*) from paid) payments, (select count(*) from paid where status = 'confirmed' and decided_at < created_at + interval '3 days') payments_quick,
       (select count(*) from links, since where created_at > t) links, (select count(*) from links, since where created_at > t and replied_at is not null) links_answered,
       (select count(*) from invites, since where created_at > t) invites, (select count(*) from invites, since where created_at > t and used_at is not null) invites_used,
       (select count(*) from argued) disputes, (select count(*) from argued where state = 'open') disputes_open,
       (select coalesce(round(extract(epoch from avg(took)) / 3600), 0) from argued where took is not null) dispute_hours,
       (select count(*) from app_events, since where at > t and name = 'receipt-correct') receipts_right,
       (select count(*) from app_events, since where at > t and name in ('receipt-correct', 'receipt-corrected', 'receipt-read-failed')) receipts`,
  )) as Record<string, number>;
  await log('month', c);
  await tellOwner('month', 30, 'How Split did in the last 30 days', [
    `Settled groups: ${c.groups_settled} of ${c.groups}`, `New people who added a bill in a day: ${c.joined_with_bill} of ${c.joined}`,
    `Payments confirmed in 3 days: ${c.payments_quick} of ${c.payments}`, `Bill links answered: ${c.links_answered} of ${c.links}`, `Invites used: ${c.invites_used} of ${c.invites}`,
    `Disputes: ${c.disputes}, still open ${c.disputes_open}, about ${c.dispute_hours} hours each`, `Receipts read right: ${c.receipts_right} of ${c.receipts}`,
  ].join('. '));
  return c;
}

/** Runs every step, even when one before it failed. The answer holds counts only. */
export async function nightly(): Promise<{ ok: boolean; steps: Record<string, unknown> }> {
  const steps: Record<string, unknown> = {};
  const failed: string[] = [];
  for (const [name, run] of Object.entries({ check, backup, month, cleanup, usage, failures })) {
    try {
      steps[name] = await run();
    } catch (e) {
      const code = (e as { code?: string }).code ?? (e as Error).name;
      failed.push(name);
      steps[name] = { failed: code };
      console.error('nightly step failed', name, code);
      await log('nightly-failed', { step: name, code }).catch(() => {});
    }
  }
  if (failed.length) await tellOwner('nightly-failed', 1, 'The nightly check did not finish', `These steps failed: ${failed.join(', ')}. The others were done.`).catch(() => {});
  return { ok: !failed.length, steps };
}
