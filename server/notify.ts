import type { Changes } from '../shared/api';
import type { Note } from './change';
import type { Db } from './db';
import { newId } from './ids';

/** Tells one person's open apps to look again. Inside change(), use tx.touch() instead. */
export const bump = (db: Db, person: string, kind: Changes['items'][number]['kind']) =>
  db.q(
    `with up as (insert into feed (person_id, rev) values ($1, 1) on conflict (person_id) do update set rev = feed.rev + 1 returning person_id, rev)
     insert into feed_items (person_id, rev, kind) select person_id, rev, $2 from up`,
    [person, kind],
  );

/**
 * Adds Activity items where tx.note() does not fit, because it skips the person who acted.
 * Used for "new sign-in" (told to the same person) and "wants to join" (that person has no record yet).
 * Returns the notes with their ids, ready for sendAlerts() after the save.
 */
export async function tell(db: Db, notes: Note[]): Promise<(Note & { id: string })[]> {
  // Always in the same order, so two saves never wait for each other.
  const ready = notes.map(n => ({ ...n, id: newId() })).sort((a, b) => (a.to < b.to ? -1 : 1));
  for (const n of ready) {
    await db.q('insert into activity (id, person_id, kind, needs_action, data, by_person) values ($1, $2, $3, $4, $5, $6)', [n.id, n.to, n.kind, n.needsAction ?? false, n.data ?? {}, n.by ?? null]);
    await bump(db, n.to, 'activity');
  }
  return ready;
}
