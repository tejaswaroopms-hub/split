import { attachDatabasePool } from '@vercel/functions';
import pg from 'pg';
import { config } from './config';

// Paise fit safely in a JavaScript number. Dates stay as YYYY-MM-DD text.
pg.types.setTypeParser(20, Number);
pg.types.setTypeParser(1700, Number);
pg.types.setTypeParser(1082, v => v);

export type Row = Record<string, any>;
export interface Db {
  /** Run a query. Always pass values separately, never inside the text. */
  q<T extends Row = Row>(text: string, values?: unknown[]): Promise<T[]>;
  /** The first row, or null. */
  one<T extends Row = Row>(text: string, values?: unknown[]): Promise<T | null>;
}

let pool: pg.Pool | null = null;
export function getPool() {
  if (!pool) {
    pool = new pg.Pool({ connectionString: config.databaseUrl, max: config.onVercel ? 5 : 15, idleTimeoutMillis: 5000, // Waiting for a free connection counts too. Vercel must answer in time; a busy test computer may take longer.
      connectionTimeoutMillis: config.onVercel ? 10000 : 40000 });
    pool.on('error', () => {});
    if (config.onVercel) attachDatabasePool(pool);
  }
  return pool;
}
export async function closePool() {
  await pool?.end();
  pool = null;
}

export const wrap = (c: { query: (t: string, v?: unknown[]) => Promise<{ rows: Row[] }> }): Db => ({
  q: async (t, v) => (await c.query(t, v)).rows as never,
  one: async (t, v) => ((await c.query(t, v)).rows[0] ?? null) as never,
});

/** For reading. Changes go through change() in change.ts. */
export const db: Db = {
  q: (t, v) => wrap(getPool()).q(t, v),
  one: (t, v) => wrap(getPool()).one(t, v),
};
