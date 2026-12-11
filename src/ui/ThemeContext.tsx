/**
 * Active-palette provider (تأمین‌کنندهٔ پالت).
 *
 * The setting is one of: system (follow the OS light/dark scheme),
 * dark, light, green — persisted in AsyncStorage. `paletteName` is the
 * effective palette after resolving `system`; components consume
 * `theme` tokens from useTheme() and rebuild their styles when the
 * palette changes.
 */
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PALETTES } from './theme';
import type { PaletteName, ThemeTokens } from './theme';

export type ThemeMode = PaletteName | 'system';

export interface ThemeContextValue {
  mode: ThemeMode;
  paletteName: PaletteName;
  theme: ThemeTokens;
  setMode: (mode: ThemeMode) => void;
}

const STORAGE_KEY = 'darspack.themeMode';

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'system',
  paletteName: 'dark',
  theme: PALETTES.dark,
  setMode: () => undefined,
});

function isThemeMode(value: string | null): value is ThemeMode {
  return value === 'system' || value === 'dark' || value === 'light' || value === 'green';
}

export function ThemeProvider({ children }: { children: ReactNode }): JSX.Element {
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('system');

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((saved) => {
        if (!cancelled && isThemeMode(saved)) setModeState(saved);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo<ThemeContextValue>(() => {
    const paletteName: PaletteName =
      mode === 'system' ? (systemScheme === 'light' ? 'light' : 'dark') : mode;
    return {
      mode,
      paletteName,
      theme: PALETTES[paletteName],
      setMode: (next: ThemeMode) => {
        setModeState(next);
        AsyncStorage.setItem(STORAGE_KEY, next).catch(() => undefined);
      },
    };
  }, [mode, systemScheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
