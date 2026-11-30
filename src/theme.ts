import { ThemeName, setTheme, theme } from './config';

// Which theme shows: ?theme=light|dark if given, else the visitor's own choice from an earlier
// visit, else the system setting, which is then followed as it changes. The small script in
// index.html makes the same choice before the first paint, so the page does not flash.

const KEY = 'helix-theme';
const params = new URLSearchParams(location.search);
const system = window.matchMedia('(prefers-color-scheme: light)');
const valid = (t: string | null): ThemeName | null => (t === 'light' || t === 'dark' ? t : null);

function stored(): ThemeName | null {
  try {
    return valid(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

const forced = valid(params.get('theme'));
const listeners = new Set<(name: ThemeName) => void>();

function apply(name: ThemeName): void {
  setTheme(name);
  document.documentElement.dataset.theme = name;
  document.documentElement.style.colorScheme = name;
  for (const fn of listeners) fn(name);
}

/** Set the palette for the first frame. */
export function initTheme(): void {
  apply(forced ?? stored() ?? (system.matches ? 'light' : 'dark'));
  system.addEventListener('change', () => {
    if (!forced && !stored()) apply(system.matches ? 'light' : 'dark');
  });
}

/** Called after every change of theme, to redraw what was drawn in the old colours. */
export function onTheme(fn: (name: ThemeName) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The visitor picked the other theme: switch, and remember it. */
export function toggleTheme(): void {
  const next: ThemeName = theme() === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Private windows may refuse storage; the switch still holds for this visit.
  }
  apply(next);
}
