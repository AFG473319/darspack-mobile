/**
 * Theme-keyed stylesheet cache.
 *
 * Each screen factory creates a full StyleSheet once per palette and
 * reuses the same objects on later renders and theme switches. The
 * cache is keyed by the factory function and the token object, so
 * unused palettes can be collected and no style set is rebuilt while
 * toggling between themes.
 */
import type { ThemeTokens } from './theme';

type StyleFactory<T> = (theme: ThemeTokens) => T;

const cache = new WeakMap<StyleFactory<unknown>, WeakMap<ThemeTokens, unknown>>();
let creations = 0;
let hits = 0;

/** Cache work since process start (for measuring theme-switch cost). */
export function getStyleCacheStats(): { creations: number; hits: number } {
  return { creations, hits };
}

export function stylesForTheme<T>(factory: StyleFactory<T>, theme: ThemeTokens): T {
  const key = factory as StyleFactory<unknown>;
  let byTheme = cache.get(key);
  if (!byTheme) {
    byTheme = new WeakMap<ThemeTokens, unknown>();
    cache.set(key, byTheme);
  }
  const cached = byTheme.get(theme);
  if (cached !== undefined) {
    hits += 1;
    return cached as T;
  }
  creations += 1;
  const styles = factory(theme);
  byTheme.set(theme, styles);
  return styles;
}
