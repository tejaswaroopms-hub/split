import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { migrate } from '../../db/migrate';
import { startPg } from '../../scripts/pg';

declare module 'vitest' { export interface ProvidedContext { pgUrl: string; template: string } }

async function running(): Promise<string | null> {
  if (!existsSync('.local/testdb.url')) return null;
  const url = readFileSync('.local/testdb.url', 'utf8');
  const c = new pg.Client({ connectionString: url + 'postgres', connectionTimeoutMillis: 3000 });
  try { await c.connect(); await c.end(); return url; } catch { return null; }
}

/** A ready-made database that each test file copies. Named after the migrations, so a changed migration makes a new one. */
export default async function setup(project: TestProject) {
  const shared = await running();
  const own = shared ? null : await startPg(`.local/test-pg-${process.pid}`, { keep: false });
  const url = shared ?? own!.url('');
  const files = readdirSync('db/migrations').sort().map(f => f + readFileSync('db/migrations/' + f, 'utf8')).join('\n');
  const template = 'tpl_' + createHash('sha256').update(files).digest('hex').slice(0, 16);
  const c = new pg.Client(url + 'postgres');
  await c.connect();
  // Two runs starting together must not both build it.
  await c.query('select pg_advisory_lock(724002)');
  if (!(await c.query('select 1 from pg_database where datname = $1', [template])).rowCount) {
    await c.query(`create database ${template}_draft`);
    await migrate(url + template + '_draft');
    await c.query(`alter database ${template}_draft rename to ${template}`);
  }
  await c.query('select pg_advisory_unlock(724002)');
  await c.end();
  project.provide('pgUrl', url);
  project.provide('template', template);
  return () => own?.stop();
}
