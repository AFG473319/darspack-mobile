/**
 * Active-palette provider (تأمین‌کنندهٔ پالت), mirroring the desktop
 * theme settings: a colour FAMILY (classic/green/pink/yellow), a MODE
 * (dark/light), and a follow-system switch. The effective palette is
 * derived in exactly one place here — family × (follow ? OS scheme :
 * saved mode) — covering all 8 desktop palettes.
 *
 * Persisted keys mirror the desktop settings names (theme_family,
 * theme_mode, follow_system). The legacy single mobile key
 * (darspack.themeMode: system/dark/light/green) migrates once on load.
 */
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { serializeStorageWrite } from '../core/storageQueue';
import { PALETTES, paletteNameFor } from './theme';
import type { PaletteName, ThemeFamily, ThemeTokens } from './theme';

let themeStorageErrorListener: ((message: string) => void) | null = null;

/** Register the app-level listener notified when a theme setting fails to persist. */
export function setThemeStorageErrorListener(listener: ((message: string) => void) | null): void {
  themeStorageErrorListener = listener;
}

function writeThemeKey(key: string, value: string): Promise<void> {
  return serializeStorageWrite(key, () => AsyncStorage.setItem(key, value)).catch(() => {
    themeStorageErrorListener?.('theme setting could not be saved');
  });
}

export type ThemeScheme = 'dark' | 'light';

export interface ThemeContextValue {
  family: ThemeFamily;
  scheme: ThemeScheme;
  followSystem: boolean;
  paletteName: PaletteName;
  theme: ThemeTokens;
  setFamily: (family: ThemeFamily) => void;
  setScheme: (scheme: ThemeScheme) => void;
  setFollowSystem: (follow: boolean) => void;
}

const FAMILY_KEY = 'darspack.themeFamily';
const SCHEME_KEY = 'darspack.themeScheme';
const FOLLOW_KEY = 'darspack.followSystem';
const LEGACY_MODE_KEY = 'darspack.themeMode';

export const ThemeContext = createContext<ThemeContextValue>({
  family: 'classic',
  scheme: 'dark',
  followSystem: false,
  paletteName: 'dark',
  theme: PALETTES.dark,
  setFamily: () => undefined,
  setScheme: () => undefined,
  setFollowSystem: () => undefined,
});

function isFamily(value: string | null): value is ThemeFamily {
  return value === 'classic' || value === 'green' || value === 'pink' || value === 'yellow';
}

export function ThemeProvider({ children }: { children: ReactNode }): JSX.Element {
  const systemScheme = useColorScheme();
  const [family, setFamilyState] = useState<ThemeFamily>('classic');
  const [scheme, setSchemeState] = useState<ThemeScheme>('dark');
  const [followSystem, setFollowState] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [savedFamily, savedScheme, savedFollow, legacy] = await Promise.all([
          AsyncStorage.getItem(FAMILY_KEY),
          AsyncStorage.getItem(SCHEME_KEY),
          AsyncStorage.getItem(FOLLOW_KEY),
          AsyncStorage.getItem(LEGACY_MODE_KEY),
        ]);
        if (cancelled) return;
        if (isFamily(savedFamily)) {
          setFamilyState(savedFamily);
          if (savedScheme === 'light' || savedScheme === 'dark') setSchemeState(savedScheme);
          setFollowState(savedFollow === '1');
          return;
        }
        // Legacy single-key migration (older mobile builds):
        // system → follow on; dark/light → classic; green → green family.
        if (legacy === 'system') {
          setFollowState(true);
        } else if (legacy === 'light') {
          setSchemeState('light');
        } else if (legacy === 'green') {
          setFamilyState('green');
        }
      } catch {
        // Defaults (classic dark) stand.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo<ThemeContextValue>(() => {
    const dark = followSystem ? systemScheme !== 'light' : scheme === 'dark';
    const paletteName = paletteNameFor(family, dark);
    return {
      family,
      scheme,
      followSystem,
      paletteName,
      theme: PALETTES[paletteName] ?? PALETTES.dark,
      setFamily: (next: ThemeFamily) => {
        setFamilyState(next);
        void writeThemeKey(FAMILY_KEY, next);
      },
      setScheme: (next: ThemeScheme) => {
        setSchemeState(next);
        void writeThemeKey(SCHEME_KEY, next);
      },
      setFollowSystem: (next: boolean) => {
        setFollowState(next);
        void writeThemeKey(FOLLOW_KEY, next ? '1' : '0');
      },
    };
  }, [family, scheme, followSystem, systemScheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
