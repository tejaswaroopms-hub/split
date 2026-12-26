import type { Db } from './db';
import { assertNotBlocked } from './blocks';
import { invalid } from './errors';
import { visiblePeople } from './visible';

/** Call before putting people on a direct bill or in a group. They must be people the caller already knows. */
export async function assertCanAdd(db: Db, me: string, people: string[], field: string): Promise<void> {
  const others = people.filter(p => p !== me);
  for (const p of others) {
    const [person] = await visiblePeople(db, me, p);
    // The same answer for "does not exist" and "exists, but you may not know that".
    if (!person || person.kind === 'deleted') throw invalid('One of these people was not found. Add them again', field);
    if (person.blocked) throw invalid(`You blocked ${person.name}. Unblock them first`, field);
  }
  await assertNotBlocked(db, me, others);
}
