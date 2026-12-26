import { useSyncExternalStore } from 'react';

/**
 * Small router. Addresses look like #/bill/123?tab=x, so the app works on any host.
 * Open sheets also get a history step, so the phone's back button closes them.
 */

export interface Route {
  path: string;
  parts: string[];
  query: URLSearchParams;
  /** 1 going deeper, -1 going back, 0 switching tab. */
  direction: number;
  depth: number;
}

function read(direction: number, depth: number): Route {
  const [path, query] = (location.hash.slice(1) || '/').split('?');
  return { path, parts: path.split('/').filter(Boolean), query: new URLSearchParams(query), direction, depth };
}

let route: Route = read(0, history.state?.depth ?? 0);
const listeners = new Set<() => void>();
function show(direction: number) {
  route = read(direction, history.state?.depth ?? 0);
  listeners.forEach(l => l());
}

export const useRoute = () => useSyncExternalStore(l => (listeners.add(l), () => listeners.delete(l)), () => route);
export const currentRoute = () => route;

interface Layer { close: () => void }
let layers: Layer[] = [];
let pushed = 0;
let ignore = 0;
let waiting: (() => void) | null = null;
let settling = false;

/** Bring browser history in line with the sheets that are open right now. */
function settle() {
  settling = false;
  if (layers.length > pushed) {
    history.pushState({ depth: route.depth, layer: true }, '');
    pushed++;
    if (layers.length > pushed) settle();
  } else if (pushed > layers.length) {
    ignore++;
    const steps = pushed - layers.length;
    pushed = layers.length;
    history.go(-steps);
  }
}
function settleSoon() {
  if (!settling) {
    settling = true;
    setTimeout(settle, 0);
  }
}

export function openLayer(close: () => void) {
  const layer = { close };
  layers.push(layer);
  settleSoon();
  return () => {
    if (!layers.includes(layer)) return;
    layers = layers.filter(l => l !== layer);
    settleSoon();
  };
}

window.addEventListener('popstate', () => {
  if (ignore > 0) {
    ignore--;
    if (ignore === 0 && waiting) {
      const next = waiting;
      waiting = null;
      next();
    }
    return;
  }
  const top = layers.pop();
  if (top) {
    pushed = Math.max(0, pushed - 1);
    top.close();
    return;
  }
  show((history.state?.depth ?? 0) < route.depth ? -1 : 1);
});

export const TABS = ['/', '/splits', '/insights', '/activity', '/profile'];

export function go(to: string, options: { replace?: boolean } = {}) {
  if (ignore > 0) {
    waiting = () => go(to, options);
    return;
  }
  const open = layers;
  layers = [];
  open.forEach(l => l.close());
  if (pushed > 0) {
    // Step back out of open sheets first, so Back never lands on a closed one.
    const steps = pushed;
    pushed = 0;
    ignore++;
    waiting = () => go(to, options);
    history.go(-steps);
    return;
  }
  const tab = TABS.includes(to.split('?')[0]);
  const depth = tab ? 0 : options.replace ? route.depth : route.depth + 1;
  history[options.replace ? 'replaceState' : 'pushState']({ depth }, '', '#' + to);
  show(tab ? 0 : options.replace ? 0 : 1);
}

/** Leave this page, closing anything open on top of it. */
export function back(fallback = '/') {
  if (route.depth > 0) {
    const steps = pushed + 1;
    layers = [];
    pushed = 0;
    history.go(-steps);
  }
  else go(fallback, { replace: true });
}

/* ---------- a place to return to after signing in ---------- */

const KEY = 'split.place';
/** Someone opened a link before signing in. Kept until this tab closes. */
export const savePlace = (path: string) => sessionStorage.setItem(KEY, path);
export const savedPlace = () => sessionStorage.getItem(KEY) ?? undefined;
export function takePlace() {
  const p = savedPlace();
  sessionStorage.removeItem(KEY);
  return p;
}
/** The code when that place is an invite. */
export const invitedBy = () => savedPlace()?.match(/^\/invite\/([^/?]+)/)?.[1];

/** What every screen gets. For #/bill/123?tab=x: id is '123', parts is ['bill', '123'] and query has tab. */
export interface ScreenProps { id: string; parts: string[]; query: URLSearchParams }
