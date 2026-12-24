import type { Db } from './db';
import { config } from './config';
import { emailHash } from './ids';

/** Two approvals at the same moment must not both take the last place. */
export const lockAccess = (tx: Db) => tx.q("select pg_advisory_xact_lock(hashtextextended('access', 0))");

/** How many people may sign in now. The owner counts, whether or not they are on the list. */
export async function allowedCount(tx: Db): Promise<number> {
  const owners = config.ownerEmails.map(emailHash);
  return owners.length + (await tx.one("select count(*) n from allowed_emails where status = 'allowed' and not (email_hash = any($1))", [owners]))!.n;
}
