/**
 * Colour palettes for darspack-mobile (پالت‌های رنگی).
 *
 * Paper-and-ink system, after the app icon: a notebook cover, cream
 * pages, one saffron bookmark. Four families (classic / green / pink /
 * yellow) × dark/light, mirroring the desktop theme settings. Surfaces
 * step from the background in small increments; separation on lists is
 * done with hairlines (borderSoft), not boxes drawn around every row.
 * Font family names match the expo-font registration.
 */
import type { FileKind } from '../core/types';

export type PaletteName =
  | 'dark'
  | 'light'
  | 'green'
  | 'green_light'
  | 'pink'
  | 'pink_light'
  | 'yellow'
  | 'yellow_light';

export type ThemeFamily = 'classic' | 'green' | 'pink' | 'yellow';

const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
} as const;

const radius = {
  sm: 10,
  md: 14,
  lg: 20,
  pill: 999,
} as const;

const font = {
  regular: 'Vazirmatn',
  medium: 'Vazirmatn-Medium',
  semiBold: 'Vazirmatn-SemiBold',
  bold: 'Vazirmatn-Bold',
} as const;

export interface ThemeTokens {
  background: string;
  surface: string;
  surface2: string;
  border: string;
  borderSoft: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  accentDim: string;
  onAccent: string;
  primary: string;
  /** Text and icons on a `danger`-filled surface. */
  onDanger: string;
  /** Text on a `primary`-filled surface (the assistant's user bubble). */
  onPrimary: string;
  danger: string;
  dangerBg: string;
  warning: string;
  warningBg: string;
  success: string;
  chip: string;
  chipBorder: string;
  chipActive: string;
  chipActiveBorder: string;
  spacing: typeof spacing;
  radius: typeof radius;
  font: typeof font;
  kindColors: Record<FileKind, string>;
}

const KIND_COLORS_ON_DARK: Record<FileKind, string> = {
  'جزوه': '#7cc7ff',
  'نمونه\u200Cسوال': '#f2c14e',
  'کاربرگ': '#8fe3b0',
  'تکلیف': '#c9a7eb',
  'سایر': '#aab2c0',
};

const KIND_COLORS_ON_LIGHT: Record<FileKind, string> = {
  'جزوه': '#1d6fb8',
  'نمونه\u200Cسوال': '#a8740a',
  'کاربرگ': '#1e8a4c',
  'تکلیف': '#7c4dbd',
  'سایر': '#5b6472',
};

export const PALETTES: Record<PaletteName, ThemeTokens> = {
  dark: {
    background: '#121826',
    surface: '#1a2236',
    surface2: '#232e47',
    border: '#2e3a55',
    borderSoft: '#263149',
    text: '#f2ecdd',
    muted: '#a8adbd',
    faint: '#79839a',
    accent: '#e0a83c',
    accentDim: '#3d2f16',
    onAccent: '#241703',
    primary: '#2d3f6e',
    onDanger: '#241703',
    onPrimary: '#fffdf7',
    danger: '#e08a84',
    dangerBg: '#3a2226',
    warning: '#f0c06a',
    warningBg: 'rgba(224, 168, 60, 0.10)',
    success: '#93c98f',
    chip: '#232e47',
    chipBorder: '#2e3a55',
    chipActive: '#3d2f16',
    chipActiveBorder: '#e0a83c',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_DARK,
  },
  light: {
    background: '#f5efe3',
    surface: '#fffdf7',
    surface2: '#ece3d0',
    border: '#d9cdb2',
    borderSoft: '#e6dcc4',
    text: '#22304a',
    muted: '#656a72',
    faint: '#9aa0a8',
    accent: '#d99a26',
    accentDim: '#f3e3bc',
    onAccent: '#241703',
    primary: '#2d3f6e',
    onDanger: '#fffdf7',
    onPrimary: '#fffdf7',
    danger: '#b23a34',
    dangerBg: '#f9e8e4',
    warning: '#8a6410',
    warningBg: 'rgba(217, 154, 38, 0.12)',
    success: '#2e7d46',
    chip: '#ece3d0',
    chipBorder: '#d9cdb2',
    chipActive: '#f3e3bc',
    chipActiveBorder: '#d99a26',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_LIGHT,
  },
  green: {
    background: '#0f1713',
    surface: '#16211b',
    surface2: '#1f2d24',
    border: '#2b4433',
    borderSoft: '#22382a',
    text: '#e9f0e6',
    muted: '#9fb3a4',
    faint: '#6f8778',
    accent: '#5cb87f',
    accentDim: '#1e3a28',
    onAccent: '#0b1a10',
    primary: '#1e5b40',
    onDanger: '#241703',
    onPrimary: '#fffdf7',
    danger: '#e08a84',
    dangerBg: '#3a2226',
    warning: '#a8dcb0',
    warningBg: 'rgba(92, 184, 127, 0.10)',
    success: '#93c98f',
    chip: '#1f2d24',
    chipBorder: '#2b4433',
    chipActive: '#1e3a28',
    chipActiveBorder: '#5cb87f',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_DARK,
  },
  green_light: {
    background: '#eef3ec',
    surface: '#f9fbf7',
    surface2: '#e4eee1',
    border: '#c8dbc6',
    borderSoft: '#dbe8d7',
    text: '#203528',
    muted: '#5f7263',
    faint: '#93a596',
    accent: '#62b57e',
    accentDim: '#d9edda',
    onAccent: '#0b1f11',
    primary: '#1f5f43',
    onDanger: '#fffdf7',
    onPrimary: '#fffdf7',
    danger: '#b23a34',
    dangerBg: '#f9e8e4',
    warning: '#2a6b45',
    warningBg: 'rgba(98, 181, 126, 0.12)',
    success: '#2e7d46',
    chip: '#e4eee1',
    chipBorder: '#c8dbc6',
    chipActive: '#d9edda',
    chipActiveBorder: '#62b57e',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_LIGHT,
  },
  pink: {
    background: '#180f15',
    surface: '#21161d',
    surface2: '#2b1d26',
    border: '#422e3b',
    borderSoft: '#352430',
    text: '#f3e8ec',
    muted: '#bfa0ad',
    faint: '#8a6d7c',
    accent: '#e58cab',
    accentDim: '#3e2231',
    onAccent: '#220a14',
    primary: '#6e2d4a',
    onDanger: '#241703',
    onPrimary: '#fffdf7',
    danger: '#e08a84',
    dangerBg: '#3a2226',
    warning: '#f4b8cb',
    warningBg: 'rgba(229, 140, 171, 0.10)',
    success: '#93c98f',
    chip: '#2b1d26',
    chipBorder: '#422e3b',
    chipActive: '#3e2231',
    chipActiveBorder: '#e58cab',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_DARK,
  },
  pink_light: {
    background: '#f8eef1',
    surface: '#fffafb',
    surface2: '#f5e3ea',
    border: '#e3c2d0',
    borderSoft: '#eed5de',
    text: '#38222c',
    muted: '#7d5f6b',
    faint: '#ab919d',
    accent: '#db7194',
    accentDim: '#f8dbe6',
    onAccent: '#300e1c',
    primary: '#8a3b5c',
    onDanger: '#fffdf7',
    onPrimary: '#fffdf7',
    danger: '#b23a34',
    dangerBg: '#f9e8e4',
    warning: '#9c3256',
    warningBg: 'rgba(219, 113, 148, 0.10)',
    success: '#2e7d46',
    chip: '#f5e3ea',
    chipBorder: '#e3c2d0',
    chipActive: '#f8dbe6',
    chipActiveBorder: '#db7194',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_LIGHT,
  },
  yellow: {
    background: '#171208',
    surface: '#211a0f',
    surface2: '#2c2314',
    border: '#4a3a1e',
    borderSoft: '#3a2e19',
    text: '#f2ead8',
    muted: '#b7a888',
    faint: '#8a7c60',
    accent: '#eec25a',
    accentDim: '#3d3013',
    onAccent: '#241703',
    primary: '#6b4c1e',
    onDanger: '#241703',
    onPrimary: '#fffdf7',
    danger: '#e08a84',
    dangerBg: '#3a2226',
    warning: '#f0c56a',
    warningBg: 'rgba(238, 194, 90, 0.10)',
    success: '#93c98f',
    chip: '#2c2314',
    chipBorder: '#4a3a1e',
    chipActive: '#3d3013',
    chipActiveBorder: '#eec25a',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_DARK,
  },
  yellow_light: {
    background: '#f7f0dd',
    surface: '#fffbf0',
    surface2: '#f1e6c8',
    border: '#e0d0a4',
    borderSoft: '#eadbb6',
    text: '#332a17',
    muted: '#776b4e',
    faint: '#a39372',
    accent: '#d9a52c',
    accentDim: '#f6e8bf',
    onAccent: '#241703',
    primary: '#6b4c1e',
    onDanger: '#fffdf7',
    onPrimary: '#fffdf7',
    danger: '#b23a34',
    dangerBg: '#f9e8e4',
    warning: '#8a6410',
    warningBg: 'rgba(217, 165, 44, 0.12)',
    success: '#2e7d46',
    chip: '#f1e6c8',
    chipBorder: '#e0d0a4',
    chipActive: '#f6e8bf',
    chipActiveBorder: '#d9a52c',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_LIGHT,
  },
};

/** Colour families (تم‌ رنگی), mirroring the desktop registry order. */
export const THEME_FAMILIES: Record<
  ThemeFamily,
  { label: string; dark: PaletteName; light: PaletteName; swatch: string }
> = {
  classic: { label: 'کلاسیک', dark: 'dark', light: 'light', swatch: '#2d3f6e' },
  green: { label: 'سبز', dark: 'green', light: 'green_light', swatch: '#5cb87f' },
  pink: { label: 'صورتی', dark: 'pink', light: 'pink_light', swatch: '#e58cab' },
  yellow: { label: 'زرد', dark: 'yellow', light: 'yellow_light', swatch: '#eec25a' },
};

/** Registry palette name for one family + mode. */
export function paletteNameFor(family: ThemeFamily, dark: boolean): PaletteName {
  const entry = THEME_FAMILIES[family] ?? THEME_FAMILIES.classic;
  return dark ? entry.dark : entry.light;
}

/** Whether a palette's surfaces are light (status-bar icon choice). */
export function isLightPalette(name: PaletteName): boolean {
  return name === 'light' || name.endsWith('_light');
}

/** Dark tokens — reference values for previews/tests; UI uses useTheme(). */
export const theme: ThemeTokens = PALETTES.dark;

/** Badge text color for a file kind on a dark palette. */
export function kindColor(kind: FileKind): string {
  return KIND_COLORS_ON_DARK[kind];
}
