import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

/** The first failure and the end of the output, without colours, as GitHub wants it: one line. */
const why = (out: string) => {
  const plain = out.replace(/\x1b\[[0-9;]*m/g, '');
  const at = plain.search(/FAIL|Error:|error TS|^ +1\) /m);
  return `${at < 0 ? '' : plain.slice(at, at + 2000)}\n...\n${plain.slice(-1200)}`.replaceAll('%', '%25').replaceAll('\r', '').replaceAll('\n', '%0A');
};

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
    // On GitHub, show the reason on the pull request too.
    if (code && process.env.GITHUB_ACTIONS) console.log(`::error title=${name} failed::${why(out)}`);
    done(!code);
  });
});

/** The JavaScript a phone downloads before Home shows: the first file, Home, and everything those need. */
function firstDownload() {
  const html = readFileSync('dist/index.html', 'utf8');
  const home = readdirSync('dist/assets').filter(f => /^home-.*\.js$/.test(f)).map(f => 'assets/' + f);
  const files = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map(m => m[1]).concat(home);
  if (!home.length) throw new Error('The file for Home was not found');
  // Files that these load at once. Parts that load later, such as sign-in, are not counted.
  for (const f of files) for (const [, next] of readFileSync('dist/' + f, 'utf8').matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)) if (!files.includes('assets/' + next)) files.push('assets/' + next);
  const kb = files.reduce((n, f) => n + gzipSync(readFileSync('dist/' + f)).length, 0) / 1000;
  const css = readdirSync('dist/assets').filter(f => f.endsWith('.css')).reduce((n, f) => n + gzipSync(readFileSync('dist/assets/' + f)).length, 0) / 1000;
  console.log(`${kb < 250 ? 'ok  ' : 'FAIL'} first download ${kb.toFixed(0)} kB of JavaScript (limit 250), ${css.toFixed(0)} kB of styles`);
  return kb < 250;
}

const first = await Promise.all([run('types', ['types']), run('unit tests', ['test:unit']), run('server tests', ['test:server']), run('build', ['build']).then(ok => ok && firstDownload())]);
const ok = first.every(Boolean) && (process.argv.includes('--quick') || (await run('journeys', ['test:e2e'])));
process.exit(ok ? 0 : 1);
