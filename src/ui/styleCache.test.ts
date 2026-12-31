import { describe, expect, it } from 'vitest';
import { getStyleCacheStats, stylesForTheme } from './styleCache';
import { PALETTES, type PaletteName, type ThemeTokens } from './theme';

describe('stylesForTheme', () => {
  it('reuses one stylesheet per factory and palette across theme switches', () => {
    const before = getStyleCacheStats().creations;
    const factory = makeFactory();
    const palettes = Object.keys(PALETTES) as PaletteName[];

    for (let cycle = 0; cycle < 3; cycle += 1) {
      for (const name of palettes) {
        const theme: ThemeTokens = PALETTES[name] ?? PALETTES.dark;
        expect(stylesForTheme(factory, theme)).toBe(stylesForTheme(factory, theme));
      }
    }

    expect(getStyleCacheStats().creations - before).toBe(palettes.length);
  });

  it('keeps separate stylesheets for distinct factories on the same palette', () => {
    const first = stylesForTheme(makeFactory(), PALETTES.dark);
    const second = stylesForTheme(makeFactory(), PALETTES.dark);
    expect(first).not.toBe(second);
  });
});

function makeFactory(): (theme: ThemeTokens) => { background: string } {
  return (theme) => ({ background: theme.background });
}
