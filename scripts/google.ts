import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { readFirebase, setLine } from './firebaseText';

/** npm run google: paste the settings Firebase shows. They are saved in .env.local on this computer and checked with Google. */
const FILE = '.env.local';
const KEEP = 'FIREBASE_WEB_CONFIG';
const say = (s = '') => console.log(s);

async function ask(): Promise<Record<string, string>> {
  say(`Connect Split to Google (free, no card)

1. Open https://console.firebase.google.com and make a project. Stay on the Spark plan.
2. Authentication > Sign-in method: turn on Google, and Email/Password.
3. Authentication > Settings > Authorised domains: add localhost if it is missing.
4. Project settings > General > Your apps: add a Web app. Copy the block that starts with "const firebaseConfig".

Paste that block here and press Enter:`);
  const lines = createInterface({ input: process.stdin });
  let text = '';
  for await (const line of lines) {
    text += line + '\n';
    if (/private_key/.test(text)) throw new Error('That is a secret service key, not the web app settings. Copy the block that starts with "const firebaseConfig".');
    const found = readFirebase(text);
    if (found && (/}/.test(line) || !line.trim())) { lines.close(); return found; }
  }
  throw new Error('Some settings are missing. Copy the whole block, from "const firebaseConfig" to the last bracket.');
}

/** Asks the person's own Firebase project what is turned on. Nothing is changed there. */
async function check(web: Record<string, string>): Promise<boolean> {
  const call = async (path: string, body?: object): Promise<{ authorizedDomains?: string[]; authUri?: string; error?: { message?: string } }> =>
    (await fetch(`https://identitytoolkit.googleapis.com/v1/${path}?key=${encodeURIComponent(web.apiKey)}`, { ...(body && { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), signal: AbortSignal.timeout(15_000) })).json();
  const [project, google, email] = await Promise.all([
    call('projects'),
    call('accounts:createAuthUri', { providerId: 'google.com', continueUri: 'http://localhost:5173' }),
    call('accounts:signInWithPassword', { email: 'nobody@example.com', password: 'not-a-real-one', returnSecureToken: false }),
  ]);
  const wrong = project.error?.message ?? '';
  if (/API key/i.test(wrong)) { say('NO   Google does not know this apiKey. Copy the block again.'); return false; }
  if (/CONFIGURATION_NOT_FOUND/.test(wrong)) { say('NO   Authentication is not started yet. Do step 2.'); return false; }
  const off = /NOT_ALLOWED|DISABLED|NOT_FOUND/;
  const rows: [boolean, string, string][] = [
    [!!google.authUri, 'Google sign-in is on', 'Google sign-in is off. Authentication > Sign-in method > Google'],
    [!off.test(email.error?.message ?? '') || /EMAIL_NOT_FOUND/.test(email.error?.message ?? ''), 'Email and password is on', 'Email and password is off. Authentication > Sign-in method > Email/Password'],
    [!!project.authorizedDomains?.includes('localhost'), 'localhost is allowed', 'localhost is missing. Authentication > Settings > Authorised domains'],
  ];
  for (const [ok, yes, no] of rows) say(ok ? `ok   ${yes}` : `NO   ${no}`);
  return rows.every(r => r[0]);
}

try {
  const old = existsSync(FILE) ? readFileSync(FILE, 'utf8') : '';
  const again = process.argv.includes('--check');
  const web = again ? readFirebase(old) : await ask();
  if (!web) throw new Error('Nothing is saved yet. Run: npm run google');
  if (!again) { writeFileSync(FILE, setLine(old, KEEP, JSON.stringify(web))); say(`\nSaved in ${FILE}. Git ignores this file.\n`); }
  const good = await check(web).catch(() => { say('Could not reach Google to check. Look at your internet, then run: npm run google -- --check'); return false; });
  say(good ? '\nReady. Open http://localhost:5173 and press Continue with Google.' : '\nFix the lines marked NO, then run: npm run google -- --check');
  process.exit(good ? 0 : 1);
} catch (e) {
  console.error('\n' + (e as Error).message);
  process.exit(1);
}
