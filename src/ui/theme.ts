/**
 * Colour palettes for darspack-mobile (پالت‌های رنگی).
 *
 * Three palettes mirror the desktop theme system: dark (navy/cream with
 * a saffron accent), light (cream surfaces, same brand accents) and
 * green (green-tinted charcoal with a green accent). The effective
 * palette follows the system colour scheme or the user's manual choice
 * (see ThemeContext). Font family names match the expo-font registration.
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
  sm: 8,
  md: 12,
  lg: 16,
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
  'سایر': '#b8bec9',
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
    background: '#14161b',
    surface: '#1a1d24',
    surface2: '#22262f',
    border: '#2e3440',
    borderSoft: '#242932',
    text: '#e9e6df',
    muted: '#9aa0ab',
    faint: '#6b7280',
    accent: '#e0a83c',
    accentDim: '#3a2f18',
    onAccent: '#1c1508',
    primary: '#2d3f6e',
    danger: '#d9736e',
    dangerBg: '#3a2020',
    warning: '#f4c96b',
    warningBg: 'rgba(230, 179, 77, 0.08)',
    success: '#8fd08f',
    chip: '#22262f',
    chipBorder: '#2e3440',
    chipActive: '#2a3a63',
    chipActiveBorder: '#e0a83c',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_DARK,
  },
  light: {
    background: '#f3f1ea',
    surface: '#fbfaf5',
    surface2: '#f1efe8',
    border: '#d8d4c8',
    borderSoft: '#e4e1d7',
    text: '#26282e',
    muted: '#656e78',
    faint: '#9aa0ab',
    accent: '#e0a83c',
    accentDim: 'rgba(224, 168, 60, 0.16)',
    onAccent: '#1c1508',
    primary: '#2d3f6e',
    danger: '#c0433c',
    dangerBg: '#fae7e5',
    warning: '#8a6410',
    warningBg: 'rgba(230, 179, 77, 0.14)',
    success: '#2e7d3e',
    chip: '#f1efe8',
    chipBorder: '#d8d4c8',
    chipActive: '#ccd8f0',
    chipActiveBorder: '#e0a83c',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_LIGHT,
  },
  green: {
    background: '#121712',
    surface: '#171d18',
    surface2: '#1e2620',
    border: '#2c3a30',
    borderSoft: '#232e27',
    text: '#e4ebe4',
    muted: '#9aa89e',
    faint: '#6e7f74',
    accent: '#46b366',
    accentDim: '#1d3324',
    onAccent: '#0e1a11',
    primary: '#1e5b40',
    danger: '#d9736e',
    dangerBg: '#3a2020',
    warning: '#a8dcb0',
    warningBg: 'rgba(143, 216, 165, 0.09)',
    success: '#8fd08f',
    chip: '#1e2620',
    chipBorder: '#2c3a30',
    chipActive: '#24503c',
    chipActiveBorder: '#46b366',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_DARK,
  },
  green_light: {
    background: '#eef2ec',
    surface: '#f7faf6',
    surface2: '#eaf0e9',
    border: '#cfd9cd',
    borderSoft: '#dde6da',
    text: '#1f2a21',
    muted: '#5a6a5e',
    faint: '#96a19a',
    accent: '#4fae6f',
    accentDim: '#dff0e5',
    onAccent: '#0e1a11',
    primary: '#1f5f43',
    danger: '#c0433c',
    dangerBg: '#fae7e5',
    warning: '#2a6b45',
    warningBg: 'rgba(79, 174, 111, 0.10)',
    success: '#2e7d3e',
    chip: '#eaf0e9',
    chipBorder: '#cfd9cd',
    chipActive: '#cfe8d8',
    chipActiveBorder: '#4fae6f',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_LIGHT,
  },
  pink: {
    background: '#1a1216',
    surface: '#211820',
    surface2: '#2a1e27',
    border: '#3d2b36',
    borderSoft: '#31222b',
    text: '#f0e6ea',
    muted: '#b39aa6',
    faint: '#806b77',
    accent: '#e88aa8',
    accentDim: '#3a2130',
    onAccent: '#1c0d13',
    primary: '#6e2d4a',
    danger: '#d9736e',
    dangerBg: '#3a2020',
    warning: '#f4b8cb',
    warningBg: 'rgba(232, 138, 168, 0.09)',
    success: '#8fd08f',
    chip: '#2a1e27',
    chipBorder: '#3d2b36',
    chipActive: '#4a2a3c',
    chipActiveBorder: '#e88aa8',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_DARK,
  },
  pink_light: {
    background: '#f7eef1',
    surface: '#fdf8fa',
    surface2: '#f7ecef',
    border: '#e0ccd4',
    borderSoft: '#eedde3',
    text: '#2e2229',
    muted: '#6d5a64',
    faint: '#a4939b',
    accent: '#cf5f82',
    accentDim: '#f7dfe7',
    onAccent: '#1c0d13',
    primary: '#8a3b5c',
    danger: '#c0433c',
    dangerBg: '#fae7e5',
    warning: '#9c3256',
    warningBg: 'rgba(207, 95, 130, 0.09)',
    success: '#2e7d3e',
    chip: '#f7ecef',
    chipBorder: '#e0ccd4',
    chipActive: '#f0cfdb',
    chipActiveBorder: '#cf5f82',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_LIGHT,
  },
  yellow: {
    background: '#191510',
    surface: '#201b14',
    surface2: '#292219',
    border: '#3d3323',
    borderSoft: '#30281c',
    text: '#efe9dc',
    muted: '#b3a68f',
    faint: '#827869',
    accent: '#e8b93c',
    accentDim: '#3a2f18',
    onAccent: '#1c1508',
    primary: '#6b4c1e',
    danger: '#d9736e',
    dangerBg: '#3a2020',
    warning: '#f0c56a',
    warningBg: 'rgba(232, 185, 60, 0.09)',
    success: '#8fd08f',
    chip: '#292219',
    chipBorder: '#3d3323',
    chipActive: '#4a3a1e',
    chipActiveBorder: '#e8b93c',
    spacing,
    radius,
    font,
    kindColors: KIND_COLORS_ON_DARK,
  },
  yellow_light: {
    background: '#f5f0e2',
    surface: '#fcfaf3',
    surface2: '#f5f0e2',
    border: '#ded3bb',
    borderSoft: '#ebe3d2',
    text: '#2b261c',
    muted: '#6c6450',
    faint: '#9c937e',
    accent: '#d9a52c',
    accentDim: '#f7eccf',
    onAccent: '#1c1508',
    primary: '#6b4c1e',
    danger: '#c0433c',
    dangerBg: '#fae7e5',
    warning: '#8a6410',
    warningBg: 'rgba(217, 165, 44, 0.09)',
    success: '#2e7d3e',
    chip: '#f5f0e2',
    chipBorder: '#ded3bb',
    chipActive: '#f1e3bd',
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
  classic: { label: 'کلاسیک', dark: 'dark', light: 'light', swatch: '#e0a83c' },
  green: { label: 'سبز', dark: 'green', light: 'green_light', swatch: '#46b366' },
  pink: { label: 'صورتی', dark: 'pink', light: 'pink_light', swatch: '#e88aa8' },
  yellow: { label: 'زرد', dark: 'yellow', light: 'yellow_light', swatch: '#e8b93c' },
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
