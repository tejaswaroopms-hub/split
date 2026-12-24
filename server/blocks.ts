import type { Db } from './db';
import { notAllowed } from './errors';

/**
 * Call before adding people to a group or a bill. Refuses when any of them blocked the caller.
 * The message never says why, because blocking is private.
 */
export async function assertNotBlocked(db: Db, byPersonId: string, otherPersonIds: string[]): Promise<void> {
  if (!otherPersonIds.length) return;
  if (await db.one('select 1 from blocks where person_id = $1 and by_person = any($2::uuid[]) limit 1', [byPersonId, otherPersonIds])) throw notAllowed('You cannot add this person');
}
