import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'vite';

/**
 * Runs the real data layer (src/data, src/device) in a real browser against the real server, on an empty page
 * with no screens. So these checks do not break when a screen is redrawn.
 *   const p = await open(browser, 'Asha');           // signed in
 *   await p.evaluate(() => split.actions.addPerson({ name: 'Ravi' }));
 */
const ENTRY = `
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import * as actions from '/src/data/actions.ts';
import * as api from '/src/data/api.ts';
import * as draft from '/src/data/draft.ts';
import * as google from '/src/device/google.ts';
import * as hooks from '/src/data/hooks.ts';
import * as images from '/src/data/images.ts';
import * as lock from '/src/device/appLock.ts';
import * as reader from '/src/device/readReceipt.ts';
import { idb } from '/src/data/idb.ts';
const split = (window.split = { actions, api, draft, google, hooks, images, lock, reader, idb, view: {}, paths: [], save: null });
function Probe() {
  const snapshot = hooks.useSnapshot();
  const pages = hooks.usePages(snapshot ? '/bills' : null);
  const list = hooks.useBillsWithWaiting(pages.items);
  split.save = hooks.useSave(actions.createGroup);
  split.view = { session: hooks.useSession(), snapshot, sync: hooks.useSync(), outbox: hooks.useOutbox(), pages, list, save: split.save, draft: draft.useDraft() };
  return null;
}
split.mount = () => createRoot(document.body.appendChild(document.createElement('div'))).render(createElement(Probe));
split.mount();
`;
let bundle: Promise<string> | undefined;
const code = () => (bundle ??= build({
  configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'entry', resolveId: id => (id === 'virtual:harness' ? '\0harness' : undefined), load: id => (id === '\0harness' ? ENTRY : undefined) }],
  build: { write: false, minify: false, modulePreload: false, rollupOptions: { input: 'virtual:harness', output: { codeSplitting: false } as never } },
}).then(r => {
  const out = (Array.isArray(r) ? r[0] : r) as { output: { type: string; code?: string }[] };
  return out.output.find(o => o.type === 'chunk')!.code!;
}));

declare global {
  // The modules above, reached from page.evaluate.
  // eslint-disable-next-line no-var
  var split: any;
}

export async function harness(context: BrowserContext): Promise<Page> {
  const js = await code();
  const page = await context.newPage();
  await context.route('**/harness', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><script type="module" src="/harness.js"></script></body></html>' }));
  await context.route('**/harness.js', r => r.fulfill({ contentType: 'text/javascript', body: js }));
  await page.goto('/harness');
  await expect.poll(() => page.evaluate(() => globalThis.split?.view.session?.state)).not.toBe('loading');
  return page;
}

let n = 0;
export const email = (name: string) => `${name.toLowerCase()}-${Date.now().toString(36)}-${process.pid}-${n++}@example.com`;

let baseUrl = '';
export const useBase = (url: string) => { baseUrl = url; };
/** The owner's cookies, once per worker, so many tests do not meet the sign-in limit. */
let owner: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;

/** Lets someone in, as the owner would. */
export async function allow(browser: Browser, address: string) {
  const context = await browser.newContext({ storageState: owner });
  const headers = { origin: new URL(baseUrl).origin };
  const post = async (path: string, data: object) => { const r = await context.request.post(baseUrl + '/api' + path, { headers, data }); expect(r.status(), await r.text()).toBe(200); };
  if (!owner) {
    await post('/session', { test: { email: 'owner@example.com', name: 'Owner' }, device: 'test' });
    owner = await context.storageState();
  }
  await post('/access', { changeId: crypto.randomUUID(), email: address, status: 'allowed' });
  await context.close();
}

/** A new browser with this person signed in. */
export async function open(browser: Browser, name: string, address = email(name)) {
  await allow(browser, address);
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await harness(context);
  await page.evaluate(([e, who]) => split.google.testSignIn(e, who), [address, name]);
  await expect.poll(() => page.evaluate(() => split.view.session.state)).toMatch(/^(in|setup)$/);
  await expect.poll(() => page.evaluate(() => !!split.view.snapshot)).toBe(true);
  const id: string = await page.evaluate(() => split.view.snapshot.me.personId);
  return { page, context, id, email: address };
}

/** A bill for equal parts, in whole paise. */
export const billFor = (title: string, total: number, payer: string, people: string[], groupId: string | null = null) => {
  const each = Math.floor(total / people.length);
  const shares = Object.fromEntries(people.map((p, i) => [p, each + (i < total - each * people.length ? 1 : 0)]));
  return { title, total, date: new Date().toISOString().slice(0, 10), category: 'food', groupId, payers: [{ id: payer, amount: total }], participants: people, method: 'equal', input: {}, shares };
};
