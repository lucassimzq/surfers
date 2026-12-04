/**
 * Light, Dark or Match system (Settings, General). The styles pick their colours with
 * `@media (prefers-color-scheme: …)`, which only follows the system. To force one, every such rule in our own style
 * sheets is rewritten: for Dark, "(prefers-color-scheme: dark)" becomes "all" and "(prefers-color-scheme: light)"
 * becomes "not all" (and the other way round for Light). Match system puts the rules back as they were written.
 * Artifact pages are their own documents and keep following the system.
 */
export type ThemeMode = 'system' | 'light' | 'dark';
const KEY = 'surfers-theme';
const SCHEME = /\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/g;

/** A media condition as it should read under `mode`. Pure, for tests. */
export function mediaFor(written: string, mode: ThemeMode): string {
  if (mode === 'system') return written;
  return written.replace(SCHEME, (_m, scheme: string) => (scheme === mode ? 'all' : 'not all'));
}

export function themeMode(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

const written = new WeakMap<CSSMediaRule, string>();

function walk(rules: CSSRuleList, mode: ThemeMode) {
  for (const r of Array.from(rules)) {
    if (typeof CSSMediaRule !== 'undefined' && r instanceof CSSMediaRule) {
      const was = written.get(r) ?? r.media.mediaText;
      if (/prefers-color-scheme/.test(was)) {
        written.set(r, was);
        const now = mediaFor(was, mode);
        if (r.media.mediaText !== now) r.media.mediaText = now;
      }
    }
    const inner = (r as CSSGroupingRule).cssRules;
    if (inner) walk(inner, mode);
  }
}

/** Applies the mode to every style sheet we can read (our own; others throw and are skipped). */
export function applyTheme(mode: ThemeMode = themeMode()): void {
  if (typeof document === 'undefined') return;
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules, mode);
    } catch {}
  }
  // Scroll bars, form controls and the page's own canvas follow too.
  document.documentElement.style.colorScheme = mode === 'system' ? '' : mode;
  document.documentElement.dataset.theme = mode;
}

export function setTheme(mode: ThemeMode): void {
  try {
    if (mode === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
  } catch {}
  applyTheme(mode);
}

/** At start: now, once every style sheet has loaded, and whenever a screen loaded later brings its own sheet. */
export function startTheme(): void {
  const again = () => themeMode() !== 'system' && applyTheme();
  again();
  window.addEventListener('load', again, { once: true });
  new MutationObserver((changes) => {
    for (const c of changes)
      for (const n of Array.from(c.addedNodes)) {
        if (n instanceof HTMLLinkElement) n.addEventListener('load', again, { once: true });
        else if (n instanceof HTMLStyleElement) again();
      }
  }).observe(document.head, { childList: true });
}
