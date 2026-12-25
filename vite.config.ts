import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Plugin } from 'vite';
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
  return {
    name: 'local-api',
    configureServer(s) {
      s.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();
        (s.ssrLoadModule('/server/node.ts') as Promise<typeof import('./server/node')>).then(m => m.default(req, res)).catch(next);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), offline(), localApi()],
  // Only the app itself, not old builds lying in other folders.
  optimizeDeps: { entries: ['index.html', 'src/**/*.{ts,tsx}', '!src/**/*.test.ts'] },
  // Database files change all the time. Watching them can freeze the local server.
  server: { port: 5173, watch: { ignored: ['**/.local/**', '**/test-results/**'] } },
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['shared/**/*.test.ts', 'src/**/*.test.ts', 'scripts/**/*.test.ts'] } },
      { extends: true, test: { name: 'server', include: ['tests/server/**/*.test.ts'], globalSetup: 'tests/server/global.ts', testTimeout: 20000, hookTimeout: 40000 } },
    ],
  },
});
