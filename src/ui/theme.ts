import { useLayoutEffect } from 'react';
import type { Theme } from '../../shared/api';

const KEY = 'split.theme';
const dark = matchMedia('(prefers-color-scheme: dark)');
const kept = () => localStorage.getItem(KEY) as Theme | null;

/** Light, dark, or like the phone. The last choice is remembered here, so the next start has it before the server answers. */
export function useTheme(chosen?: Theme) {
  const theme = chosen ?? kept() ?? 'auto';
  useLayoutEffect(() => {
    if (chosen) localStorage.setItem(KEY, chosen);
    const apply = () => {
      const t = theme === 'auto' ? (dark.matches ? 'dark' : 'light') : theme;
      document.documentElement.dataset.theme = t;
      document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'dark' ? '#080A16' : '#C6D0FF');
    };
    apply();
    dark.addEventListener('change', apply);
    return () => dark.removeEventListener('change', apply);
  }, [theme, chosen]);
}
