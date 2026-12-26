import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.gz': 'application/gzip' };

/** Serves .vercel/output with the same rules Vercel follows: headers, then the server, then files. */
export async function serveOutput(port: number) {
  const out = resolve('.vercel/output');
  const { routes } = JSON.parse(readFileSync(out + '/config.json', 'utf8')) as { routes: { src?: string; headers?: Record<string, string>; dest?: string }[] };
  const { default: api } = await import(pathToFileURL(out + '/functions/api/index.func/index.mjs').href);
  const root = out + sep + 'static';
  createServer((req, res) => {
    const [path, query] = (req.url ?? '/').split('?');
    for (const r of routes) {
      const hit = r.src && path.match(new RegExp(r.src));
      if (!hit) continue;
      for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
      if (r.dest) {
        req.url = r.dest.replace('$1', encodeURIComponent(hit[1]).replaceAll('%2F', '/')) + (query ? '&' + query : '');
        return void api(req, res).catch((e: Error) => { console.error(e); res.statusCode = 500; res.end(); });
      }
    }
    const file = resolve(root, '.' + decodeURIComponent(path === '/' ? '/index.html' : path));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) { res.statusCode = 404; return res.end('Not found'); }
    res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
    res.end(readFileSync(file));
  }).listen(port, '127.0.0.1', () => console.log(`ready on http://127.0.0.1:${port}`));
}
