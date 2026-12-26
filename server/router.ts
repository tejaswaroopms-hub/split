import type { ZodType } from 'zod';

/** The signed-in person. Always taken from the session cookie, never from the request. */
export interface Caller { userId: string; personId: string; sessionId: string; owner: boolean; name: string }

export interface Ctx {
  req: Request;
  url: URL;
  params: Record<string, string>;
  query: URLSearchParams;
  /** Throws 401 when nobody is signed in. Only `public` routes may skip reading it. */
  me: Caller;
  /** A cookie or other header to add to the answer. */
  setHeader(name: string, value: string): void;
}

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  /** Works without signing in. Everything else is refused before the handler runs. */
  public?: boolean;
  /** Give the handler the raw request instead of checked JSON. */
  raw?: boolean;
  /** Requests per person (or per address when public) per minute. */
  perMinute?: number;
  /** Count calls in memory instead of the database. For addresses that open apps ask every few seconds. */
  light?: boolean;
  body?: ZodType;
  run: (ctx: Ctx, body: any) => Promise<unknown>;
}

type Opts<B> = { public?: boolean; raw?: boolean; perMinute?: number; light?: boolean; body?: ZodType<B> };
const make = (method: Route['method']) =>
  <B = undefined>(path: string, opts: Opts<B>, run: (ctx: Ctx, body: B) => Promise<unknown>): Route => ({ method, path: '/api' + path, ...opts, run } as Route);
export const get = make('GET');
export const post = make('POST');
export const put = make('PUT');
export const patch = make('PATCH');
export const del = make('DELETE');

export function match(routes: Route[], method: string, path: string): { route: Route; params: Record<string, string> } | null {
  const have = path.split('/').filter(Boolean);
  let found: { route: Route; params: Record<string, string>; fixed: number } | null = null;
  for (const route of routes) {
    if (route.method !== method) continue;
    const want = route.path.split('/').filter(Boolean);
    if (want.length !== have.length) continue;
    const params: Record<string, string> = {};
    let fixed = 0;
    const ok = want.every((w, i) => {
      if (w.startsWith(':')) { try { params[w.slice(1)] = decodeURIComponent(have[i]); return true; } catch { return false; } }
      fixed++;
      return w === have[i];
    });
    // The more exact address wins: /people/match before /people/:id.
    if (ok && (!found || fixed > found.fixed)) found = { route, params, fixed };
  }
  return found;
}
