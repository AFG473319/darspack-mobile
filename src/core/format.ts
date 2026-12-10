/**
 * Tiny Persian display formatting helpers (pure, no RN imports).
 * Port target: desktop shows sizes plainly; the mobile UI wants
 * Persian digits, e.g. «۱۲۳ بایت» or «۱٫۵ مگابایت».
 */
import { persianDigits } from './normalize';

const UNITS: readonly string[] = [
  'بایت',
  'کیلوبایت',
  'مگابایت',
  'گیگابایت',
  'ترابایت',
];

/**
 * Format a number with Persian digits and Persian separators:
 * thousands grouped with ٬ (U+066C), decimals marked with ٫ (U+066B).
 * e.g. persianNumber(1234567.5) → «۱٬۲۳۴٬۵۶۷٫۵».
 */
export function persianNumber(n: number): string {
  if (!Number.isFinite(n)) return persianDigits(String(n));
  const sign = n < 0 ? '-' : '';
  const raw = String(Math.abs(n));
  if (raw.includes('e') || raw.includes('E')) {
    // Exponential notation (very large/small counts) — just convert digits.
    return sign + persianDigits(raw.replace('.', '\u066B'));
  }
  const [intPart = '0', fracPart] = raw.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u066C');
  const body = fracPart !== undefined ? `${grouped}\u066B${fracPart}` : grouped;
  return sign + persianDigits(body);
}

/**
 * Format a byte size Persian-style: «۰ بایت», «۱۲۳ بایت», «۱٫۵ مگابایت».
 * Non-finite or non-positive sizes display as «۰ بایت». Values use binary
 * (1024-based) units with at most one decimal place.
 */
export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) {
    return `${persianNumber(0)} ${UNITS[0] ?? 'بایت'}`;
  }
  if (size < 1024) {
    return `${persianNumber(Math.round(size))} ${UNITS[0] ?? 'بایت'}`;
  }
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(1).replace('.', '\u066B');
  return `${persianDigits(text)} ${UNITS[unit] ?? 'بایت'}`;
}
