import { useCallback, useRef, useState } from 'react';
import { newTry, toProblem, type ApiFail, type Try } from './api';

const same = (input: unknown) => JSON.stringify(input, (_, v) => (v instanceof Blob ? [v.size, v.type] : v)) ?? '';

export interface Save<I, O> {
  /** Resolves to the answer, or undefined when it failed (then `error` says why). */
  run: (input: I) => Promise<O | undefined>;
  /** The same thing again, safely. */
  retry: () => Promise<O | undefined>;
  busy: boolean;
  error?: ApiFail;
  clear: () => void;
}

/**
 * Save something once, however often the button is pressed:
 *   const save = useSave(createGroup);
 *   const done = await save.run({ name, type, memberIds });   // undefined when it failed
 * The change ID is made before the first try and kept until it works or the input changes.
 */
export function useSave<I, O>(action: (input: I, t: Try) => Promise<O>): Save<I, O> {
  const [state, setState] = useState<{ busy: boolean; error?: ApiFail }>({ busy: false });
  const now = useRef<{ key: string; input: I; t: Try } | null>(null);
  const busy = useRef(false);
  const act = useRef(action);
  act.current = action;

  const run = useCallback(async (input: I) => {
    if (busy.current) return undefined;
    busy.current = true;
    const key = same(input);
    const was = now.current;
    // Changed after a lost answer: a new change, but the same record, so there can never be two.
    if (!was || was.key !== key) now.current = { key, input, t: was?.t.maybe ? { ...newTry(), id: was.t.id, maybe: true } : newTry() };
    const mine = now.current!;
    mine.input = input;
    setState({ busy: true });
    try {
      const out = await act.current(input, mine.t);
      now.current = null;
      setState({ busy: false });
      return out;
    } catch (e) {
      const error = toProblem(e);
      if (error.code === 'unsure') mine.t = { ...mine.t, maybe: true };
      setState({ busy: false, error });
      return undefined;
    } finally {
      busy.current = false;
    }
  }, []);
  const retry = useCallback(async () => (now.current ? run(now.current.input) : undefined), [run]);
  const clear = useCallback(() => setState(s => (s.error ? { busy: s.busy } : s)), []);
  return { run, retry, clear, ...state };
}
