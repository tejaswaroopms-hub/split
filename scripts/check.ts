import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

/** npm run check: everything that must pass before a change is merged. Independent parts run together. */
const run = (name: string, args: string[]) => new Promise<boolean>(done => {
  const t = Date.now();
  let out = '';
  const p = spawn('npm', ['run', '--silent', ...args], { shell: true });
  p.stdout.on('data', d => (out += d));
  p.stderr.on('data', d => (out += d));
  p.on('exit', code => {
    console.log(`${code ? 'FAIL' : 'ok  '} ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
    if (code) console.log(out);
    done(!code);
  });
});

/** The JavaScript a phone downloads before the first screen: the entry file and everything it needs at once. */
function firstDownload() {
  const html = readFileSync('dist/index.html', 'utf8');
  const files = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map(m => m[1]);
  const kb = files.reduce((n, f) => n + gzipSync(readFileSync('dist/' + f)).length, 0) / 1000;
  const css = readdirSync('dist/assets').filter(f => f.endsWith('.css')).reduce((n, f) => n + gzipSync(readFileSync('dist/assets/' + f)).length, 0) / 1000;
  console.log(`${kb < 250 ? 'ok  ' : 'FAIL'} first download ${kb.toFixed(0)} kB of JavaScript (limit 250), ${css.toFixed(0)} kB of styles`);
  return kb < 250;
}

const first = await Promise.all([run('types', ['types']), run('unit tests', ['test:unit']), run('server tests', ['test:server']), run('build', ['build']).then(ok => ok && firstDownload())]);
const ok = first.every(Boolean) && (process.argv.includes('--quick') || (await run('journeys', ['test:e2e'])));
process.exit(ok ? 0 : 1);
