import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, relative } from 'node:path';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/** Writes sw.js with the list of files the app needs to open offline. */
function offline(): Plugin {
  let out = 'dist';
  const walk = (dir: string): string[] => readdirSync(dir).flatMap(f => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
  return {
    name: 'offline',
    apply: 'build',
    configResolved(c) { out = c.build.outDir; },
    closeBundle() {
      if (!existsSync('sw.template.js')) return;
      const template = readFileSync('sw.template.js', 'utf8');
      // The receipt reader is large, so it is saved the first time it is used.
      const files = walk(out).map(f => relative(out, f).replaceAll('\\', '/')).filter(f => !f.startsWith('ocr/') && f !== 'sw.js' && !f.endsWith('.woff')).sort();
      const hash = createHash('sha256').update(template);
      for (const f of files) hash.update(f).update(readFileSync(join(out, f)));
      writeFileSync(join(out, 'sw.js'), template.replace('__VERSION__', hash.digest('hex').slice(0, 10)).replace('__FILES__', JSON.stringify(files.map(f => '/' + f))));
    },
  };
}

/** Runs the real server code inside Vite on this computer, so there is one address for everything. */
function localApi(): Plugin {
  const use = (load: () => Promise<{ handle: (r: Request) => Promise<Response> }>): Connect.NextHandleFunction => (req, res, next) => {
    if (!req.url?.startsWith('/api/')) return next();
    void answer(req, res, load).catch(next);
  };
  async function answer(req: IncomingMessage, res: ServerResponse, load: () => Promise<{ handle: (r: Request) => Promise<Response> }>) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const { handle } = await load();
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !k.startsWith(':')) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const r = await handle(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
    res.statusCode = r.status;
    r.headers.forEach((v, k) => { if (k !== 'set-cookie') res.setHeader(k, v); });
    const cookies = r.headers.getSetCookie();
    if (cookies.length) res.setHeader('set-cookie', cookies);
    res.end(Buffer.from(await r.arrayBuffer()));
  }
  return {
    name: 'local-api',
    configureServer(s) { s.middlewares.use(use(() => s.ssrLoadModule('/server/app.ts') as never)); },
    configurePreviewServer(s) {
      const file = new URL('./server/app.ts', import.meta.url).href;
      s.middlewares.use(use(async () => { const { tsImport } = await import('tsx/esm/api'); return (cached ??= tsImport(file, import.meta.url)) as never; }));
    },
  };
}
let cached: Promise<unknown> | undefined;

export default defineConfig({
  plugins: [react(), offline(), localApi()],
  // Only the app itself, not old builds lying in other folders.
  optimizeDeps: { entries: ['index.html', 'src/**/*.{ts,tsx}', '!src/**/*.test.ts'] },
  // Database files change all the time. Watching them can freeze the local server.
  server: { port: 5173, watch: { ignored: ['**/.local/**', '**/test-results/**'] } },
  preview: { port: 4173 },
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['shared/**/*.test.ts', 'src/**/*.test.ts'] } },
      { extends: true, test: { name: 'server', include: ['tests/server/**/*.test.ts'], globalSetup: 'tests/server/global.ts', testTimeout: 20000, hookTimeout: 40000 } },
    ],
  },
});
