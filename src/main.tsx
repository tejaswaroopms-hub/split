import '@fontsource/anek-latin/latin-400.css';
import '@fontsource/anek-latin/latin-500.css';
import '@fontsource/anek-latin/latin-600.css';
import '@fontsource/anek-latin/latin-700.css';
import '@fontsource/baloo-2/latin-600.css';
import '@fontsource/baloo-2/latin-700.css';
import './design/fonts.css';
import './design/tokens.css';
import './design/app.css';
import { AnimatePresence, LazyMotion, MotionConfig, useIsPresent } from 'motion/react';
import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { useSession, useSnapshot, useSync } from './data/hooks';
import { openNewVersion, startWorker, useNewVersion } from './device/install';
import { go, savePlace, takePlace, TABS, useRoute, type Route, type ScreenProps } from './nav';
import { Btn, count, EASE, Empty, ErrorState, haptic, Icon, m, OfflineBar, Skeleton, SPRING, toast, Toasts, type IconName } from './ui/kit';
import { keepFocus } from './ui/keepFocus';
import { useLockOn } from './ui/lock';
import { Splash } from './ui/splash';
import { useTheme } from './ui/theme';

/* ---------- which screen an address shows ---------- */

type Load = () => Promise<{ default: ComponentType<ScreenProps> }>;
const screen = (load: Load, title: string) => ({ load, title, View: lazy(load) });
const SCREENS = {
  '': screen(() => import('./screens/home'), 'Home'),
  splits: screen(() => import('./screens/splits'), 'Splits'),
  insights: screen(() => import('./screens/insights'), 'Insights'),
  activity: screen(() => import('./screens/activity'), 'Activity'),
  profile: screen(() => import('./screens/profile'), 'Profile'),
  group: screen(() => import('./screens/group'), 'Group'),
  'new-group': screen(() => import('./screens/groupForm'), 'Group details'),
  simplify: screen(() => import('./screens/simplify'), 'Simplify'),
  person: screen(() => import('./screens/person'), 'Person'),
  bill: screen(() => import('./screens/bill'), 'Bill'),
  add: screen(() => import('./screens/addBill'), 'Add bill'),
  receipt: screen(() => import('./screens/receipt'), 'Scan bill'),
  settle: screen(() => import('./screens/settle'), 'Settle up'),
  payment: screen(() => import('./screens/payment'), 'Payment'),
  contacts: screen(() => import('./screens/contacts'), 'Friends and contacts'),
  security: screen(() => import('./screens/security'), 'Security'),
  alerts: screen(() => import('./screens/alertsSettings'), 'Alerts'),
  access: screen(() => import('./screens/access'), 'People allowed'),
  privacy: screen(() => import('./screens/privacy'), 'Privacy'),
  open: screen(() => import('./screens/open'), 'Shared bill'),
  invite: screen(() => import('./screens/invite'), 'Invite'),
};
/** All components on one page, to look at while building. */
const Kit = import.meta.env.DEV ? screen(() => import('./screens/kitPage'), 'Kit') : undefined;

/** #/group/ID/edit, #/group/ID/simplify and #/bill/ID/edit are screens of their own. */
function find({ parts: [name = '', , part] }: Route) {
  if (part === 'edit' && name === 'group') return SCREENS['new-group'];
  if (part === 'edit' && name === 'bill') return { ...SCREENS.add, title: 'Edit bill' };
  if (part === 'simplify' && name === 'group') return SCREENS.simplify;
  if (name === 'kit') return Kit;
  return Object.hasOwn(SCREENS, name) ? SCREENS[name as keyof typeof SCREENS] : undefined;
}
/** These open for anyone, signed in or not. */
const PUBLIC = ['open', 'privacy', ...(import.meta.env.DEV ? ['kit'] : [])];
const Start = lazy(() => import('./screens/start'));
const LockGate = lazy(() => import('./screens/security').then(s => ({ default: s.LockGate })));

/* ---------- when something breaks ---------- */

/** Only which screen it was. Never names, amounts or what someone typed. */
function report(where: string) {
  void fetch('/api/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'crash', data: { where } }), keepalive: true }).catch(() => {});
}
keepFocus();

// Mistakes in buttons and in work that goes on behind the screen. A few are enough to find the cause.
let told = 0;
const outside = (e: unknown) => {
  // A lost connection or an answer the app already explains is not a crash.
  if (told >= 3 || !(e instanceof Error) || 'code' in e || /fetch|network|load failed|dynamically imported|preload|module script/i.test(e.message)) return;
  told++;
  report('outside');
};
window.addEventListener('error', e => outside(e.error));
window.addEventListener('unhandledrejection', e => outside(e.reason));
const NotOpened = ({ again }: { again: () => void }) => <div className="pad" style={{ margin: 'auto', paddingBlock: 40 }}><ErrorState title="This page did not open" text={navigator.onLine ? 'Your bills are safe. Open it again.' : "You're offline and this page is not saved on your phone yet."} onRetry={again} /></div>;
class Guard extends Component<{ where: string; children: ReactNode; whole?: boolean }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError = () => ({ broken: true });
  componentDidCatch(e: Error) {
    // A page that could not be downloaded is a network problem, not a crash.
    if (!/dynamically imported|preload|module script/i.test(e.message)) report(this.props.where);
  }
  render() {
    if (!this.state.broken) return this.props.children;
    const again = () => { if (this.props.whole) location.hash = '#/'; location.reload(); };
    const said = <NotOpened again={again} />;
    return this.props.whole ? <div className="shell"><div className="page flow">{said}</div></div> : said;
  }
}
// After an update the old files are gone from the server. Load the new version, once.
window.addEventListener('vite:preloadError', () => {
  if (!navigator.onLine || Date.now() - Number(sessionStorage.getItem('split.reloaded') ?? 0) < 60_000) return;
  sessionStorage.setItem('split.reloaded', String(Date.now()));
  location.reload();
});

/* ---------- pages ---------- */

const scrolls = new Map<string, number>();
const slide = {
  in: (d: number) => (d === 0 ? { opacity: 0, x: 0, y: 8 } : d > 0 ? { opacity: 1, x: '100%', y: 0 } : { opacity: 1, x: '-24%', y: 0 }),
  on: { opacity: 1, x: 0, y: 0 },
  out: (d: number) => (d === 0 ? { opacity: 0, x: 0 } : d > 0 ? { opacity: 1, x: '-24%' } : { opacity: 1, x: '100%' }),
};

function Page({ route, first }: { route: Route; first: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const [mine] = useState(route);
  const here = useIsPresent();
  const found = find(mine);
  useLayoutEffect(() => {
    const el = ref.current!;
    const place = mine.direction <= 0 ? scrolls.get(mine.path) ?? 0 : 0;
    el.scrollTop = place;
    // The content may arrive a moment later, so try again when it grows.
    const grow = new MutationObserver(() => { if (el.scrollTop < place) el.scrollTop = place; });
    if (place) grow.observe(el, { childList: true, subtree: true });
    const stop = setTimeout(() => grow.disconnect(), 800);
    const keep = () => { scrolls.set(mine.path, el.scrollTop); el.toggleAttribute('data-scrolled', el.scrollTop > 8); };
    el.addEventListener('scroll', keep, { passive: true });
    return () => { clearTimeout(stop); grow.disconnect(); el.removeEventListener('scroll', keep); };
  }, []);
  useEffect(() => {
    document.title = found ? `${found.title} · Split` : 'Split';
    // Screen readers and keyboards start at the top of the new page.
    if (!first && !ref.current!.contains(document.activeElement)) ref.current!.focus({ preventScroll: true });
  }, []);
  return (
    // Going back, the page that leaves slides off the top of the one beneath.
    <m.main ref={ref} tabIndex={-1} inert={!here} className={`page ${TABS.includes(mine.path) ? 'tabbed' : 'flow'} ${mine.path === '/' ? 'home' : ''}`} style={{ zIndex: Math.min(mine.depth, 15) }} custom={route.direction} variants={slide} initial="in" animate="on" exit="out" transition={{ duration: route.direction === 0 ? 0.2 : 0.34, ease: EASE }}>
      <Guard where={mine.parts[0] ?? 'home'}>
        <Suspense fallback={<div className="pad" style={{ paddingTop: 24 }}><Skeleton kind="page" /></div>}>
          {found ? <found.View id={mine.parts[1] ?? ''} parts={mine.parts} query={mine.query} />
            : <div className="pad" style={{ margin: 'auto' }}><Empty art="search" title="This page does not exist" text="The link may be old." action={<Btn size="md" onClick={() => go('/', { replace: true })}>Go home</Btn>} /></div>}
        </Suspense>
      </Guard>
    </m.main>
  );
}

const BAR: [string, string, IconName, IconName][] = [
  ['/', 'Home', 'home', 'home-on'],
  ['/splits', 'Splits', 'layers', 'layers-on'],
  ['/insights', 'Insights', 'pie', 'pie-on'],
  ['/activity', 'Activity', 'bell', 'bell-on'],
  ['/profile', 'Profile', 'user', 'user-on'],
];
function TabBar({ path, waiting }: { path: string; waiting: number }) {
  return (
    <nav className="tabwrap" aria-label="Main">
      <div className="tab">
        {BAR.map(([to, label, off, on]) => {
          const here = path === to;
          const need = to === '/activity' ? waiting : 0;
          return (
            <button key={to} type="button" className={here ? 'on' : ''} aria-current={here ? 'page' : undefined} onClick={() => { haptic.pick(); if (here) document.querySelector('.page.tabbed')?.scrollTo({ top: 0, behavior: 'smooth' }); else go(to); }}>
              <span className="at">{here && <m.i className="pill" layoutId="tab" transition={SPRING} />}<Icon n={here ? on : off} />{need > 0 && <span className="bdg" aria-hidden="true">{need > 99 ? '99+' : need}</span>}</span>
              <span>{label}{need > 0 && <span className="sr">, {count(need, 'thing needs', 'things need')} you</span>}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

/* ---------- the app ---------- */

const quiet = matchMedia('(prefers-reduced-motion: reduce)').matches;

function App() {
  const route = useRoute();
  const { state } = useSession();
  const snap = useSnapshot();
  const { online, saving, stale } = useSync();
  const locked = useLockOn();
  const fresh = useNewVersion();
  const first = useRef(true);
  const [name] = route.parts;
  const open = PUBLIC.includes(name);
  const inside = state === 'in';
  const [early, setEarly] = useState(!open && !quiet);
  useTheme(snap?.me.settings.theme);

  useEffect(() => {
    // Long enough for the name to appear, then it goes as soon as we know who is here.
    const t = setTimeout(() => setEarly(false), 1000);
    first.current = false;
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!inside) return;
    // Fetch the most used pages quietly, so they open at once.
    const t = setTimeout(() => { for (const k of ['', 'splits', 'insights', 'activity', 'profile', 'add', 'bill'] as const) void SCREENS[k].load().catch(() => {}); }, 2500);
    return () => clearTimeout(t);
  }, [inside]);

  // Someone opened a link before signing in: remember it, and go there afterwards.
  const was = useRef(state);
  useEffect(() => {
    const before = was.current;
    was.current = state;
    if (state === 'loading' || open) return;
    if (!inside) {
      if (before === 'in') go('/', { replace: true });
      else if (name && name !== 'start') savePlace(location.hash.slice(1));
    } else if (name === 'start') go(takePlace() ?? '/', { replace: true });
    else if (before !== 'in') takePlace();
  }, [state, route]);

  const waiting = inside ? snap?.actions.length ?? 0 : 0;
  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    (waiting ? nav.setAppBadge?.(waiting) : nav.clearAppBadge?.())?.catch(() => {});
  }, [waiting]);
  useEffect(() => { if (fresh) toast('A new version of Split is ready', { icon: 'refresh', action: 'Update', onAction: openNewVersion }); }, [fresh]);

  const tabbed = inside && TABS.includes(route.path);
  // A new address is a new page, so links to one tab of a screen always open that tab.
  const pages = <AnimatePresence initial={false} custom={route.direction}><Page key={route.path + '?' + route.query} route={route} first={first.current} /></AnimatePresence>;
  const all = (
    <>
      {pages}
      <AnimatePresence initial={false}>{tabbed && <m.div key="tabs" initial={{ y: 120 }} animate={{ y: 0 }} exit={{ y: 120 }} transition={{ duration: 0.28, ease: EASE }} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 20 }}><TabBar path={route.path} waiting={waiting} /></m.div>}</AnimatePresence>
      <AnimatePresence initial={false}>{tabbed && route.path === '/' && <m.button key="add" type="button" className="fabx" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.6, opacity: 0 }} whileTap={{ scale: 0.95 }} transition={SPRING} onClick={() => { haptic.tap(); go('/add'); }}><Icon n="plus" />Add bill</m.button>}</AnimatePresence>
    </>
  );
  return (
    <div className="shell">
      {state !== 'loading' && <OfflineBar online={online} saving={saving} stale={stale} />}
      <div className="stage">
        <Suspense fallback={null}>
          {/* The start screens stay underneath, so what was typed is still there after reading the privacy note. */}
          {!inside && state !== 'loading' && name !== 'open' && name !== 'kit' && <div inert={open} style={{ display: 'contents' }}><Start /></div>}
          {open ? pages : inside && (locked ? <LockGate>{all}</LockGate> : all)}
        </Suspense>
      </div>
      <div id="over" />
      <Toasts high={tabbed && route.path === '/'} />
      <AnimatePresence>{!open && (early || state === 'loading') && <Splash key="splash" />}</AnimatePresence>
    </div>
  );
}

/** Movement comes before the first screen, because pages can only change with it. */
const root = createRoot(document.getElementById('root')!);
import('./ui/features').then(
  f => root.render(<LazyMotion features={f.default} strict><MotionConfig reducedMotion="user"><Guard where="app" whole><App /></Guard></MotionConfig></LazyMotion>),
  () => { document.documentElement.dataset.theme = 'light'; root.render(<div className="shell"><div className="page flow"><NotOpened again={() => location.reload()} /></div></div>); },
);
// A friend who only opens one shared bill does not need the whole app on their phone.
if (!location.hash.startsWith('#/open/')) startWorker();
