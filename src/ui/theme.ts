/**
 * Dark theme tokens for darspack-mobile.
 *
 * Background/surface/text colors mirror the desktop phone-web client
 * (#14161b / #1a1d24 / #22262f / #e9e6df); the accent is a calm teal.
 * Font family names match the expo-font registration in App.tsx.
 */
import type { FileKind } from '../core/types';

export const theme = {
  background: '#14161b',
  surface: '#1a1d24',
  surface2: '#22262f',
  border: '#2e3440',
  borderSoft: '#242932',
  text: '#e9e6df',
  muted: '#9aa0ab',
  faint: '#6b7280',
  accent: '#4cc2ae',
  accentDim: 'rgba(76, 194, 174, 0.16)',
  onAccent: '#0d1a17',
  primary: '#2d3f6e',
  danger: '#e08a84',
  dangerBg: 'rgba(217, 115, 110, 0.14)',
  warning: '#e8c268',
  warningBg: 'rgba(232, 194, 104, 0.13)',
  success: '#8fd08f',
  chip: '#22262f',
  chipBorder: '#2e3440',
  chipActive: '#2d3f6e',
  chipActiveBorder: '#4cc2ae',
  spacing: {
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
  },
  radius: {
    sm: 8,
    md: 12,
    lg: 16,
    pill: 999,
  },
  font: {
    regular: 'Vazirmatn',
    medium: 'Vazirmatn-Medium',
    semiBold: 'Vazirmatn-SemiBold',
    bold: 'Vazirmatn-Bold',
  },
} as const;

/** Foreground color per file kind (badge text/border on the desktop dark palette). */
export const KIND_COLORS: Record<FileKind, string> = {
  'جزوه': '#7cc7ff',
  'نمونه\u200Cسوال': '#f2c14e',
  'کاربرگ': '#8fe3b0',
  'تکلیف': '#c9a7eb',
  'سایر': '#b8bec9',
};

/** Badge text color for a file kind. */
export function kindColor(kind: FileKind): string {
  return KIND_COLORS[kind];
}
