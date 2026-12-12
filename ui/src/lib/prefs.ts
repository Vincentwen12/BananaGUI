import type { Lang } from './i18n';

export type ThemeMode = 'light' | 'dark' | 'system';

export function readTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('banana-theme-mode');
    if (saved === 'dark' || saved === 'light' || saved === 'system') return saved;
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function readLang(): Lang {
  try {
    return localStorage.getItem('banana-lang') === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

export function readNumber(key: string, fallback: number): number {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  } catch {
    return fallback;
  }
}
