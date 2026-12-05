const KEY = 'tsui-theme';
const ATTRIBUTE = 'data-theme';

export type Theme = 'light' | 'dark';

function stored(): Theme | null {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function remember(theme: Theme): void {
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    // The choice then lasts until the page closes.
  }
}

export function currentTheme(): Theme {
  const set = document.documentElement.getAttribute(ATTRIBUTE);
  if (set === 'light' || set === 'dark') {
    return set;
  }
  return 'dark';
}

/** Applies the saved choice; without one the page is dark, whatever the system prefers. */
export function initTheme(): void {
  document.documentElement.setAttribute(ATTRIBUTE, stored() ?? 'dark');
}

export function toggleTheme(): Theme {
  const next: Theme = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute(ATTRIBUTE, next);
  remember(next);
  return next;
}
