import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, inject } from 'vitest';
import type { ApiError, Me } from '../../shared/api';

/**
 * Starts the real server code on a private copy of the database.
 *
 *   const app = await startApp();
 *   const tej = await app.user('Tej');           // signed in and set up
 *   const { group } = await tej.post('/groups', { ... });   // changeId is added for you
 *   const e = await tej.fails('GET', '/bills/' + id);        // the ApiError, with its status
 */
export async function startApp(env: Record<string, string> = {}) {
  const base = inject('pgUrl');
  const name = 't_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Client(base + 'postgres');
  await admin.connect();
  await admin.query(`create database ${name} template ${inject("template")} strategy file_copy`);
  await admin.end();
  Object.assign(process.env, {
    DATABASE_URL: base + name, SPLIT_TEST_AUTH: '1', OWNER_EMAILS: 'owner@example.com', PRIVACY_CONTACT: 'privacy@example.com',
    SPLIT_LOCAL_FILES: `.local/test-files/${name}`, CRON_SECRET: 'cron', ...env,
  });
  const { handle } = await import('../../server/app');
  const { closePool, db } = await import('../../server/db');
  const { inFlight } = await import('../../server/change');
  afterAll(async () => {
    await Promise.all(inFlight);
    await closePool();
    const c = new pg.Client(base + 'postgres');
    await c.connect();
    await c.query(`drop database if exists ${name} with (force)`);
    await c.end();
  });

  const raw = (method: string, path: string, o: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
    handle(new Request('http://split.test/api' + path, {
      method,
      headers: { host: 'split.test', origin: 'http://split.test', ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers },
      body: o.body === undefined ? undefined : o.body instanceof Uint8Array ? (o.body as BodyInit) : JSON.stringify(o.body),
    }));

  const client = (cookie?: string) => {
    const call = async (method: string, path: string, body?: Record<string, unknown>) => {
      const r = await raw(method, path, { cookie, body: method === 'GET' ? undefined : { changeId: randomUUID(), ...body } });
      const data = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
      return { status: r.status, data };
    };
    const ok = async (method: string, path: string, body?: Record<string, unknown>) => {
      const r = await call(method, path, body);
      if (r.status !== 200) throw new Error(`${method} ${path} gave ${r.status}: ${JSON.stringify(r.data)}`);
      return r.data;
    };
    return {
      cookie,
      call,
      get: (p: string) => ok('GET', p),
      post: (p: string, b?: Record<string, unknown>) => ok('POST', p, b),
      put: (p: string, b?: Record<string, unknown>) => ok('PUT', p, b),
      patch: (p: string, b?: Record<string, unknown>) => ok('PATCH', p, b),
      del: (p: string, b?: Record<string, unknown>) => ok('DELETE', p, b),
      async fails(method: string, path: string, body?: Record<string, unknown>): Promise<ApiError & { status: number }> {
        const r = await call(method, path, body);
        if (r.status < 400) throw new Error(`${method} ${path} should have failed but gave ${JSON.stringify(r.data)}`);
        return { ...r.data.error, status: r.status };
      },
    };
  };

  return {
    db, raw, client,
    /** Signs in with the local test sign-in. The owner email and anyone already allowed get in; others are allowed first. */
    async user(who: string, o: { email?: string; allow?: boolean } = {}) {
      const email = o.email ?? who.toLowerCase().replace(/\W/g, '') + '@example.com';
      if (o.allow !== false) {
        const { emailHash } = await import('../../server/ids');
        await db.q("insert into allowed_emails (email_hash, email, status) values ($1, $2, 'allowed') on conflict do nothing", [emailHash(email), email]);
      }
      const r = await raw('POST', '/session', { body: { test: { email, name: who }, device: 'Test phone' } });
      if (r.status !== 200) throw new Error('sign in failed: ' + (await r.text()));
      const cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
      const { me } = (await r.json()) as { me: Me };
      return { ...client(cookie), me, id: me.personId, email };
    },
  };
}
export type App = Awaited<ReturnType<typeof startApp>>;
