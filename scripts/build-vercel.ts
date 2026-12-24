import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { migrate } from '../db/migrate';
import { FUNCTION, OUTPUT } from './output';

/** npm run build:vercel, after the phone app is built into dist/. Makes .vercel/output. */
const out = '.vercel/output';
const fn = `${out}/functions/api/index.func`;

// Database changes go first. They only add things, so the version that is still online keeps working.
if (process.env.VERCEL_ENV === 'production' || process.env.SPLIT_MIGRATE === '1') {
  const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is missing in the Vercel settings');
  await migrate(url, console.log);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });
cpSync('dist', `${out}/static`, { recursive: true });
await build({
  entryPoints: ['server/node.ts'], outfile: `${fn}/index.mjs`, bundle: true, platform: 'node', target: 'node24', format: 'esm', minify: true, legalComments: 'none', logLevel: 'warning',
  external: ['pg-native'],
  // Some libraries still use the older way of loading files.
  banner: { js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);" },
});
writeFileSync(`${fn}/.vc-config.json`, JSON.stringify(FUNCTION, null, 2));
writeFileSync(`${out}/config.json`, JSON.stringify(OUTPUT, null, 2));
console.log('ready for Vercel');
