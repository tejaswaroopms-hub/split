import { getPool, wrap, type Db } from './db';

/** For the few saves that cannot use change(), because the person acting has no record yet. All saved together, or nothing. */
export async function transaction<T>(run: (db: Db) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let broken: Error | undefined;
  try {
    await client.query('begin');
    const out = await run(wrap(client));
    await client.query('commit');
    return out;
  } catch (e) {
    await client.query('rollback').catch(x => { broken = x; });
    throw e;
  } finally {
    client.release(broken);
  }
}
