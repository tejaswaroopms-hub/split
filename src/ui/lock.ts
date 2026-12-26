import { useSyncExternalStore } from 'react';

/**
 * App lock, the part the shell needs. While it is on, the shell shows signed-in screens only inside
 * `LockGate` from src/screens/security.tsx, which decides when they may be seen.
 */
const KEY = 'split.lock';
const listeners = new Set<() => void>();
export const lockOn = () => localStorage.getItem(KEY) === 'on';
export function setLockOn(on: boolean) {
  if (on) localStorage.setItem(KEY, 'on');
  else localStorage.removeItem(KEY);
  listeners.forEach(f => f());
}
export const useLockOn = () => useSyncExternalStore(f => (listeners.add(f), () => listeners.delete(f)), lockOn);
