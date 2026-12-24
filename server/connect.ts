import { tryAgain } from './again';
import type { Tx } from './change';
import type { Db, Row } from './db';
import { Fail, invalid } from './errors';

/**
 * A friend who was added by name now has an account. Every record that points to the guest is moved to the account,
 * and the balances are worked out again. Nothing about the bills changes except who they belong to.
 */

/** Everything the guest is part of: whole groups, and everyone they share a direct bill or payment with. */
async function reach(db: Db, guest: string) {
  const groups = await db.q(
    `select group_id id from group_members where person_id = $1
     union select b.group_id from bills b where b.group_id is not null and (exists (select 1 from bill_shares s where s.bill_id = b.id and s.person_id = $1) or exists (select 1 from bill_payers y where y.bill_id = b.id and y.person_id = $1))
     union select t.group_id from payment_parts t join payments p on p.id = t.payment_id where t.group_id is not null and $1 in (p.from_person, p.to_person)`,
    [guest],
  );
  const people = await db.q(
    `with direct as (
       select b.id from bills b where b.group_id is null and (exists (select 1 from bill_shares s where s.bill_id = b.id and s.person_id = $1) or exists (select 1 from bill_payers y where y.bill_id = b.id and y.person_id = $1))
     )
     select s.person_id id from direct d join bill_shares s on s.bill_id = d.id
     union select y.person_id from direct d join bill_payers y on y.bill_id = d.id
     union select from_person from payments where to_person = $1
     union select to_person from payments where from_person = $1`,
    [guest],
  );
  return { groups: groups.map(g => g.id as string), people: people.map(p => p.id as string) };
}

/**
 * Takes the locks for everything a connect changes. Must be the first lock of the change.
 * After this no new bill, payment or group can point to the guest until we finish.
 */
export async function lockForConnect(tx: Tx, o: { guest?: string; me: string; group?: string }): Promise<{ groups: string[] }> {
  const { guest, me, group } = o;
  const found = guest ? await reach(tx, guest) : { groups: [], people: [] };
  const groups = [...found.groups, ...(group ? [group] : [])];
  const people = guest ? [guest, me, ...found.people] : [];
  await tx.lock({ groups, people });
  if (guest) {
    // The database makes any new record that points to this guest wait for this row, and we wait for those already on their way.
    await tx.one('select id from people where id = $1 for update', [guest]);
    const now = await reach(tx, guest);
    if (now.groups.some(g => !groups.includes(g)) || now.people.some(p => !people.includes(p))) throw tryAgain();
  }
  return { groups: found.groups };
}

/** Moves everything from the guest to the account. Call after lockForConnect(). */
export async function takeOver(tx: Tx, guest: string, me: string, groups: string[]) {
  const clash = await tx.one(
    `with mine as (select bill_id from bill_shares where person_id = $2 union select bill_id from bill_payers where person_id = $2 union select bill_id from disputes where by_person = $2 and state = 'open'),
          theirs as (select bill_id from bill_shares where person_id = $1 union select bill_id from bill_payers where person_id = $1 union select bill_id from disputes where by_person = $1 and state = 'open')
     select b.title from mine join theirs using (bill_id) join bills b on b.id = bill_id order by b.created_at limit 1`,
    [guest, me],
  );
  if (clash) throw invalid(`You are already on the bill "${clash.title}" next to this person, so you cannot be the same person. Ask your friend to change that bill first`);
  if (await tx.one('select 1 from payments where (from_person = $1 and to_person = $2) or (from_person = $2 and to_person = $1) limit 1', [guest, me]))
    throw invalid('There is a payment between you and this person, so you cannot be the same person. Ask your friend to help first');

  const bills = (await tx.q('select bill_id id from bill_shares where person_id = $1 union select bill_id from bill_payers where person_id = $1', [guest])).map(b => b.id as string);
  const payments = (await tx.q('select id from payments where $1 in (from_person, to_person)', [guest])).map(p => p.id as string);

  // Both were in the same group: one row stays, with the better place of the two.
  await tx.q(
    `update group_members m set
       status = case when m.status in ('active', 'invited') or g.status in ('active', 'invited') then 'active' else m.status end,
       added_at = least(m.added_at, g.added_at), joined_at = coalesce(least(m.joined_at, g.joined_at), now()),
       ended_at = case when m.status in ('active', 'invited') or g.status in ('active', 'invited') then null else m.ended_at end
     from group_members g where g.person_id = $1 and m.group_id = g.group_id and m.person_id = $2`,
    [guest, me],
  );
  await tx.q('delete from group_members g where person_id = $1 and exists (select 1 from group_members m where m.group_id = g.group_id and m.person_id = $2)', [guest, me]);
  await tx.q("update group_members set person_id = $2, joined_at = coalesce(joined_at, now()), status = case when status = 'invited' then 'active' else status end where person_id = $1", [guest, me]);

  for (const [table, column] of [
    ['bill_shares', 'person_id'], ['bill_payers', 'person_id'], ['bill_history', 'by_person'], ['bill_comments', 'by_person'], ['disputes', 'by_person'], ['disputes', 'resolved_by'],
    ['payments', 'from_person'], ['payments', 'to_person'], ['payments', 'recorded_by'], ['payment_history', 'by_person'], ['receipts', 'uploaded_by'],
    ['simplify_plans', 'applied_by'], ['simplify_plans', 'undone_by'], ['activity', 'person_id'], ['activity', 'by_person'], ['reports', 'person_id'], ['links', 'person_id'],
  ]) await tx.q(`update ${table} set ${column} = $2 where ${column} = $1`, [guest, me]);

  // Saved details name people by id. When both ids are in one old version, joining them would lose a line, so that one stays as it was.
  const swap = (c: string) => `case when ${c}::text like '%' || $2::text || '%' then ${c} else replace(${c}::text, $1::text, $2::text)::jsonb end`;
  const named = "concat(before::text, after::text) like '%' || $1::text || '%'";
  await tx.q(`update bill_history set before = ${swap('before')}, after = ${swap('after')} where ${named}`, [guest, me]);
  await tx.q(`update payment_history set before = ${swap('before')}, after = ${swap('after')} where ${named}`, [guest, me]);
  await tx.q("update activity set data = replace(data::text, $1::text, $2::text)::jsonb where data::text like '%' || $1::text || '%'", [guest, me]);

  // A new version, so an edit started before this moment is asked to look again.
  await tx.q('update bill_shares s set reply_version = b.version + 1 from bills b where b.id = s.bill_id and b.id = any($1) and s.reply_version = b.version', [bills]);
  await tx.q('update bills set version = version + 1, updated_at = now(), input = replace(input::text, $2::text, $3::text)::jsonb where id = any($1)', [bills, guest, me]);
  await tx.q('update payments set version = version + 1 where id = any($1)', [payments]);
  await tx.q('update groups set version = version + 1 where id = any($1)', [groups]);

  // Lines of an applied plan. A debt between the two is now a debt to oneself, so it goes.
  for (const p of await tx.q('select id, transfers, entries from simplify_plans where group_id = any($1)', [groups])) {
    const move = (list: { from: string; to: string }[]) =>
      list.map(t => ({ ...t, from: t.from === guest ? me : t.from, to: t.to === guest ? me : t.to })).filter(t => t.from !== t.to);
    await tx.q('update simplify_plans set transfers = $2, entries = $3 where id = $1', [p.id, JSON.stringify(move(p.transfers)), JSON.stringify(move(p.entries))]);
  }

  // Their old links would now speak for an account, so they stop working.
  await tx.q('update links set cancelled_at = now() where person_id = $1 and cancelled_at is null', [me]);
  await tx.q('update invites set cancelled_at = now() where person_id = $1 and used_at is null and cancelled_at is null', [guest]);
  await tx.q('insert into contacts (owner_id, person_id) select owner_id, $2 from contacts where person_id = $1 and owner_id <> $2 on conflict do nothing', [guest, me]);
  await tx.q('delete from contacts where person_id = $1', [guest]);
  await tx.q('insert into blocks (by_person, person_id) select by_person, $2 from blocks where person_id = $1 and by_person <> $2 on conflict do nothing', [guest, me]);
  await tx.q('delete from blocks where person_id = $1', [guest]);
  await tx.q("insert into mutes (person_id, target_kind, target_id) select person_id, 'person', $2 from mutes where target_kind = 'person' and target_id = $1 and person_id <> $2 on conflict do nothing", [guest, me]);
  await tx.q("delete from mutes where target_kind = 'person' and target_id = $1", [guest]);
  await tx.q('delete from feed_items where person_id = $1', [guest]);
  await tx.q('delete from feed where person_id = $1', [guest]);
  await tx.q('update people set merged_into = $2, email_hash = null where id = $1', [guest, me]);

  // Open apps look again at everything that moved.
  for (const b of await tx.q('select bill_id id, array_agg(person_id) people from (select bill_id, person_id from bill_shares union select bill_id, person_id from bill_payers) x where bill_id = any($1) group by bill_id', [bills])) tx.touch(b.people, 'bill', b.id);
  for (const p of await tx.q('select id, from_person, to_person from payments where id = any($1)', [payments])) tx.touch([p.from_person, p.to_person], 'payment', p.id);
  for (const g of await tx.q('select group_id id, array_agg(person_id) people from group_members where group_id = any($1) group by group_id', [groups])) tx.touch(g.people, 'group', g.id);
}

/** An invite that can still be used. Takes the row, so one code can never be used twice. */
export async function openInvite(db: Db, codeHash: string, hold = false): Promise<Row> {
  const i = await db.one(
    `select i.*, p.name from_name, p.kind from_kind from invites i join people p on p.id = i.from_person where i.code_hash = $1 ${hold ? 'for update of i' : ''}`,
    [codeHash],
  );
  if (!i) throw new Fail('not-found', 'This invite was not found. Check the link');
  if (i.used_at) throw new Fail('gone', 'This invite has already been used');
  if (i.cancelled_at || i.from_kind !== 'user') throw new Fail('gone', 'This invite was cancelled');
  if (+i.expires_at < Date.now()) throw new Fail('gone', 'This invite has expired. Ask your friend for a new one');
  return i;
}
