import type { Person } from '../shared/api';
import type { Db } from './db';

/**
 * Photos are sent as an address, not inside every snapshot, so a small update stays small (the free plans limit traffic).
 * The mark changes with the photo, so phones may keep each one for good. Use PHOTO_MARK in a query on people `p`.
 */
export const PHOTO_MARK = 'left(md5(p.photo), 10)';
export const photoUrl = (id: string, mark: string | null) => (mark ? `/api/people/${id}/photo?v=${mark}` : undefined);

/**
 * Everyone this person may see, without themself: their own friends, people in the same groups, and people on
 * the same bills and payments. A UPI ID is added only for account holders they share a bill, payment or active group with.
 * With `only`, just that one person, or an empty list when they may not be seen.
 */
export async function visiblePeople(db: Db, me: string, only?: string): Promise<Person[]> {
  const rows = await db.q(
    `with my_bills as (
       select bill_id from bill_shares where person_id = $1 union select bill_id from bill_payers where person_id = $1
     ), shared as (
       select s.person_id id from my_bills b join bill_shares s on s.bill_id = b.bill_id
       union select y.person_id from my_bills b join bill_payers y on y.bill_id = b.bill_id
       union select to_person from payments where from_person = $1
       union select from_person from payments where to_person = $1
       union select b from balances where a = $1
       union select a from balances where b = $1
       union select o.person_id from group_members m join group_members o on o.group_id = m.group_id
         where m.person_id = $1 and m.status = 'active' and o.status = 'active'
     ), seen as (
       select id from shared
       union select person_id from contacts where owner_id = $1
       union select person_id from blocks where by_person = $1
       -- Someone who left still sees who was there, but not who came later.
       union select o.person_id from group_members m join group_members o on o.group_id = m.group_id
         where m.person_id = $1 and (m.ended_at is null or o.added_at <= m.ended_at)
       union select g.owner_id from group_members m join groups g on g.id = m.group_id where m.person_id = $1 and m.ended_at is null
       union select x.created_by from my_bills b join bills x on x.id = b.bill_id
       union select h.by_person from my_bills b join bill_history h on h.bill_id = b.bill_id
       -- Whoever acted in an Activity item has to have a name on screen.
       union select by_person from activity where person_id = $1 and by_person is not null
     )
     select p.id, p.name, ${PHOTO_MARK} photo, p.color, p.kind, p.created_by,
       case when p.kind = 'user' and p.id in (select id from shared) then u.upi end upi,
       exists (select 1 from contacts c where c.owner_id = $1 and c.person_id = p.id) friend,
       exists (select 1 from blocks k where k.by_person = $1 and k.person_id = p.id) blocked
     from people p left join users u on u.person_id = p.id
     where p.id in (select id from seen) and p.id <> $1 and ($2::uuid is null or p.id = $2)
     order by lower(p.name), p.id`,
    [me, only ?? null],
  );
  return rows.map(r => ({
    id: r.id, name: r.name, photo: photoUrl(r.id, r.photo), color: r.color, kind: r.kind, upi: r.upi ?? undefined,
    blocked: r.blocked || undefined, friend: r.friend || undefined, mine: (r.kind === 'guest' && r.created_by === me) || undefined,
  }));
}

/** The account holders who can see this person, so their open apps hear about a new name or photo. */
export async function whoSees(db: Db, person: string): Promise<string[]> {
  const rows = await db.q(
    `with my_bills as (
       select bill_id from bill_shares where person_id = $1 union select bill_id from bill_payers where person_id = $1
     ), near as (
       select owner_id id from contacts where person_id = $1
       union select s.person_id from my_bills b join bill_shares s on s.bill_id = b.bill_id
       union select y.person_id from my_bills b join bill_payers y on y.bill_id = b.bill_id
       union select to_person from payments where from_person = $1
       union select from_person from payments where to_person = $1
       union select o.person_id from group_members m join group_members o on o.group_id = m.group_id where m.person_id = $1
     )
     select u.person_id from users u where u.person_id in (select id from near) and u.person_id <> $1`,
    [person],
  );
  return rows.map(r => r.person_id);
}
