import { attachDatabasePool, waitUntil } from '@vercel/functions';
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

/** Writes down which query was slow. Its text never holds values, so nothing personal is kept. */
function slow(text: string, ms: number) {
  const job = getPool().query('insert into app_events (name, data) values ($1, $2)', ['slow', { query: text.replace(/\s+/g, ' ').trim().slice(0, 80), ms }]).then(() => {}, () => {});
  if (config.onVercel) waitUntil(job);
}
type Client = { query: (t: string, v?: unknown[]) => Promise<{ rows: Row[] }> };
async function rows(c: Client, text: string, values?: unknown[]) {
  const start = Date.now();
  const r = await c.query(text, values);
  if (Date.now() - start > 1000) slow(text, Date.now() - start);
  return r.rows;
}
export const wrap = (c: Client): Db => ({
  q: async (t, v) => (await rows(c, t, v)) as never,
  one: async (t, v) => ((await rows(c, t, v))[0] ?? null) as never,
});

/** For reading. Changes go through change() in change.ts. */
export const db: Db = {
  q: (t, v) => wrap(getPool()).q(t, v),
  one: (t, v) => wrap(getPool()).one(t, v),
};
