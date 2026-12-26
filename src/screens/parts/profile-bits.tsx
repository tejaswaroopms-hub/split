import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Me, Settings } from '../../../shared/api';
import { updateMe } from '../../data/actions';
import { ApiFail, toProblem, type Try } from '../../data/api';
import { snapshot } from '../../data/core';
import { useSave } from '../../data/hooks';
import { explain, haptic, Head, Icon, toast, type IconName } from '../../ui/kit';

/** Small things that Profile, Activity, Contacts and their neighbours share. */

export const Section = ({ title, note, instead, children }: { title: string; note?: ReactNode; /** Shown in place of the list: loading, or what went wrong. */ instead?: ReactNode; children: ReactNode }) => (
  <section className="stack s2"><Head>{title}</Head>{instead || <div className="lst">{children}</div>}{note && <p className="mu">{note}</p>}</section>
);
/** A settings row that opens something. */
export const Line = ({ icon, label, note, chip, danger, onClick }: { icon: IconName; label: string; note?: ReactNode; chip?: ReactNode; danger?: boolean; onClick: () => void }) => (
  <button type="button" className={`li ${danger ? 'tx-w' : ''}`} onClick={() => { haptic.tap(); onClick(); }}>
    <span className={`lead ${danger ? 'owe' : ''}`}><Icon n={icon} /></span><span className="tx"><b>{label}</b>{note && <small>{note}</small>}</span>{chip}<Icon n="chevron" s={18} />
  </button>
);

/** useSave for a dialog: it throws the reason, so the dialog can show it and stay open. Trying again is still the same change. */
export function useSure<I, O>(action: (input: I, t: Try) => Promise<O>): (input: I) => Promise<O> {
  const why = useRef<ApiFail>(undefined);
  const save = useSave(async (i: I, t: Try) => { try { return await action(i, t); } catch (e) { why.current = toProblem(e); throw e; } });
  return useCallback(async i => {
    const out = await save.run(i);
    if (out === undefined) throw why.current ?? new ApiFail('server', 'That did not work. Try again');
    return out;
  }, [save.run]);
}

type Patch = Omit<Parameters<typeof updateMe>[0], 'settings'> & { settings?: Omit<Partial<Settings>, 'push'> & { push?: Partial<Settings['push']> } };
const waiting: Patch[] = [];
let line: Promise<void> = Promise.resolve();
const show = (list: Patch[]) => {
  const now = snapshot.get();
  if (!now) return;
  const me = list.reduce<Me>((m, { settings, ...rest }) => ({ ...m, ...(rest as object), settings: { ...m.settings, ...settings, push: { ...m.settings.push, ...settings?.push } } }), now.me);
  snapshot.set({ ...now, me });
};

/**
 * Switches change at once. If the save fails, the switch goes back and we say why.
 * Send only what changed. Quick taps are saved one after the other, so a later one never undoes an earlier one.
 */
export function quickMe(patch: Patch): Promise<void> {
  const before = snapshot.get()?.me;
  waiting.push(patch);
  show([patch]);
  return (line = line.then(async () => {
    try { await updateMe(patch as Parameters<typeof updateMe>[0]); } catch (e) {
      const now = snapshot.get();
      if (now && before) snapshot.set({ ...now, me: before });
      haptic.error();
      toast(explain(e), { icon: 'alert-circle' });
    }
    waiting.shift();
    // The server's answer does not know about the taps that are still waiting.
    show(waiting);
  }));
}

export async function copyText(text: string, said: string) {
  try { await navigator.clipboard.writeText(text); haptic.success(); toast(said, { icon: 'check-circle' }); return true; } catch {
    toast('Copying is not allowed here. Press and hold the text instead', { icon: 'alert-circle' });
    return false;
  }
}

/** One answer from the server that is not kept on the phone, for pages that open without an account. */
export function useLoad<T>(load: () => Promise<T>, key: string) {
  const [s, set] = useState<{ data?: T; error?: ApiFail; loading: boolean }>({ loading: true });
  const run = useRef(load);
  run.current = load;
  const live = useRef('');
  const reload = useCallback(async () => {
    live.current = key;
    set(o => ({ ...o, loading: true }));
    try {
      const data = await run.current();
      if (live.current === key) set({ data, loading: false });
    } catch (e) {
      const error = toProblem(e);
      // A page that is already on screen stays when only the connection is gone.
      if (live.current === key) set(o => ({ data: error.code === 'offline' ? o.data : undefined, error, loading: false }));
    }
  }, [key]);
  useEffect(() => { void reload(); return () => { live.current = ''; }; }, [reload]);
  return { ...s, reload, put: (data: T) => set({ data, loading: false }) };
}

/** Calls `onSeen` when this row has been on screen for a moment. */
export function useSeen(onSeen: () => void, on: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const act = useRef(onSeen);
  act.current = onSeen;
  useEffect(() => {
    if (!on || !ref.current) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const look = new IntersectionObserver(([e]) => { clearTimeout(t); if (e.isIntersecting) t = setTimeout(() => act.current(), 700); }, { threshold: 0.6 });
    look.observe(ref.current);
    return () => { clearTimeout(t); look.disconnect(); };
  }, [on]);
  return ref;
}
