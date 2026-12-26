import { useEffect } from 'react';
import type { PublicConfig } from '../../shared/api';
import { get } from './api';
import { cell } from './cell';
import { idb } from './idb';

const config = cell<PublicConfig | undefined>(undefined);
let loading: Promise<PublicConfig | undefined> | null = null;

/** Public settings. The saved copy is used at once, then checked with the server. */
export function loadConfig(): Promise<PublicConfig | undefined> {
  return (loading ??= (async () => {
    const kept = await idb.get<PublicConfig>('kv', 'config').catch(() => undefined);
    if (kept && !config.get()) config.set(kept);
    try {
      const c = await get<PublicConfig>('/config', { guest: true });
      config.set(c);
      void idb.put('kv', 'config', c).catch(() => {});
    } catch {
      loading = null;
    }
    return config.get();
  })());
}

/** undefined until it has loaded. */
export function useConfig(): PublicConfig | undefined {
  useEffect(() => void loadConfig(), []);
  return config.use();
}
