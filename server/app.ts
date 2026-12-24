import { waitUntil } from '@vercel/functions';
import { config } from './config';
import { db } from './db';
import { Fail, notFound } from './errors';
import { clientKey, limit, limitLight } from './limits';
import { match, type Caller, type Ctx, type Route } from './router';
import { readSession, routes as auth } from './routes/auth';
import { routes as activity } from './routes/activity';
import { routes as bills } from './routes/bills';
import { routes as events } from './routes/events';
import { routes as groups } from './routes/groups';
import { routes as jobs } from './routes/jobs';
import { routes as links } from './routes/links';
import { routes as me } from './routes/me';
import { routes as payments } from './routes/payments';
import { routes as people } from './routes/people';
import { routes as receipts } from './routes/receipts';
import { routes as simplify } from './routes/simplify';
import { routes as sync } from './routes/sync';

export const routes: Route[] = [...auth, ...me, ...people, ...sync, ...groups, ...simplify, ...bills, ...payments, ...receipts, ...links, ...activity, ...events, ...jobs];

/** An answer that takes longer than this is written down, with the address pattern only. */
const SLOW = 2000;
/** Never stops or delays the answer when it does not work. */
function record(name: string, data: Record<string, unknown>) {
  const job = db.q('insert into app_events (name, data) values ($1, $2)', [name, data]).then(() => {}, () => {});
  if (config.onVercel) waitUntil(job);
  return job;
}

const json = (body: unknown, status: number, headers: Headers) => {
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers });
};

/** One request in, one answer out. Vercel, the local server and the tests all call this. */
export async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  // Vercel sends every /api address here and passes the original path along.
  const path = url.searchParams.get('__path') !== null ? '/api/' + url.searchParams.get('__path') : url.pathname;
  url.searchParams.delete('__path');
  const headers = new Headers({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  let route: Route | undefined;
  // Until a request has passed the limits it may come from anyone, so it must not be able to write anything.
  let counted = false;
  try {
    const hit = match(routes, req.method, path);
    if (!hit) throw notFound();
    route = hit.route;

    // Only our own pages may make changes with someone's cookie.
    if (req.method !== 'GET') {
      const origin = URL.parse(req.headers.get('origin') ?? '');
      if (!origin || origin.host !== (req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? url.host)) throw new Fail('not-allowed', 'This request did not come from Split');
    }

    const caller: Caller | null = await readSession(req);
    if (!route.public && !caller) throw new Fail('signed-out', 'Please sign in again');
    const who = `${caller ? caller.personId : clientKey(req)}:${route.method} ${route.path}`;
    const most = route.perMinute ?? (route.public ? 60 : 240);
    if (route.light) limitLight(who, most);
    else await limit(who, most);
    counted = true;

    const ctx: Ctx = {
      req, url, params: hit.params, query: url.searchParams,
      get me() {
        if (!caller) throw new Fail('signed-out', 'Please sign in');
        return caller;
      },
      setHeader: (n, v) => headers.append(n, v),
    };
    let body: unknown;
    if (route.body) {
      const text = await req.text();
      if (text.length > 200_000) throw new Fail('invalid', 'That is too much to send at once');
      let value: unknown;
      try { value = text ? JSON.parse(text) : {}; } catch { throw new Fail('invalid', 'The request could not be read'); }
      const r = route.body.safeParse(value);
      if (!r.success) throw new Fail('invalid', r.error.issues[0].message, { field: r.error.issues[0].path.join('.') });
      body = r.data;
    }
    const start = Date.now();
    const out = await route.run(ctx, body);
    // The nightly job is always slow.
    if (Date.now() - start > SLOW && !route.path.startsWith('/jobs')) record('slow', { route: route.path, ms: Date.now() - start });
    if (out instanceof Response) {
      headers.forEach((v, k) => { if (!out.headers.has(k)) out.headers.append(k, v); });
      return out;
    }
    return json(out ?? {}, 200, headers);
  } catch (e) {
    if (e instanceof Fail) return json(e.toJSON(), e.status, headers);
    const code = (e as { code?: string }).code;
    // Never the error text: it could hold a name or an amount.
    console.error('failed', req.method, route?.path ?? 'unknown', code ?? (e as Error).name);
    if (!config.onVercel) console.error(e);
    if (counted) await record(req.method === 'GET' ? 'load-failed' : 'save-failed', { route: route?.path ?? null, code: code ?? null });
    return json(new Fail('server', 'Something went wrong. Nothing was saved, so you can try again').toJSON(), 500, headers);
  }
}

