import type { IncomingMessage, ServerResponse } from 'node:http';
import { handle } from './app';

/** Turns a plain Node.js request into one that handle() understands. Vercel and the local servers all come through here. */
export default async function node(req: IncomingMessage, res: ServerResponse, run: (r: Request) => Promise<Response> = handle) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    // Far above anything Split sends. Vercel stops at 4.5 MB by itself.
    if (size > 2_000_000) { res.statusCode = 413; return res.end(); }
    chunks.push(c as Buffer);
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !k.startsWith(':')) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  const scheme = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  const body = req.method === 'GET' || req.method === 'HEAD' || !chunks.length ? undefined : Buffer.concat(chunks);
  const r = await run(new Request(`${scheme}://${req.headers['x-forwarded-host'] ?? req.headers.host}${req.url}`, { method: req.method, headers, body }));
  res.statusCode = r.status;
  r.headers.forEach((v, k) => { if (k !== 'set-cookie') res.setHeader(k, v); });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) res.setHeader('set-cookie', cookies);
  res.end(Buffer.from(await r.arrayBuffer()));
}
