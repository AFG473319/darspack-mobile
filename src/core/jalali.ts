/**
 * Solar Hijri (Jalali) civil calendar (تقویم جلالی / شمسی).
 *
 * Pure date arithmetic, no platform dependencies. Gregorian dates are
 * handled as zero-padded `YYYY-MM-DD` keys and converted to and from
 * Jalali dates through a serial day count (days since 1970-01-01 in
 * the Gregorian count). Leap years follow the 33-year cycle used by
 * the official Iranian calendar (eight leaps per cycle).
 *
 * Anchors (verified against the official calendar):
 * - 1403-01-01 = 2024-03-20, 1404-01-01 = 2025-03-20,
 *   1405-01-01 = 2026-03-21, 1400-01-01 = 2021-03-21.
 */
import { persianDigits } from './normalize';

export interface JalaliDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export interface GregorianDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export const JALALI_MONTH_NAMES: readonly string[] = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];

/** Weekday names, Saturday first (the first column of a Jalali month grid). */
export const JALALI_WEEKDAYS: readonly string[] = [
  'شنبه',
  'یک\u200Cشنبه',
  'دوشنبه',
  'سه\u200Cشنبه',
  'چهارشنبه',
  'پنج\u200Cشنبه',
  'جمعه',
];

/** Short weekday labels for month grids, Saturday first. */
export const JALALI_WEEKDAYS_SHORT: readonly string[] = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];

// Jalali years whose residue modulo 33 falls in this set are leap years
// (366 days, Esfand has 30 days) in the 33-year cycle.
const LEAP_RESIDUES: ReadonlySet<number> = new Set([1, 5, 9, 13, 18, 22, 26, 30]);

const ANCHOR_JALALI_YEAR = 1403;
const ANCHOR_GREGORIAN: GregorianDate = { year: 2024, month: 3, day: 20 };

/** Whether the given Jalali year is a leap year (366 days). */
export function isLeapJalaliYear(jalaliYear: number): boolean {
  const residue = ((Math.trunc(jalaliYear) % 33) + 33) % 33;
  return LEAP_RESIDUES.has(residue);
}

/** Days in a Jalali month (month 1..12). Invalid months return 0. */
export function jalaliMonthLength(jalaliYear: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) return 0;
  if (month <= 6) return 31;
  if (month <= 11) return 30;
  return isLeapJalaliYear(jalaliYear) ? 30 : 29;
}

function isLeapGregorianYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

const GREGORIAN_MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function gregorianMonthLength(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) return 0;
  if (month === 2) return isLeapGregorianYear(year) ? 29 : 28;
  return GREGORIAN_MONTH_DAYS[month - 1] ?? 0;
}

/** Serial day number (days since 1970-01-01) for a Gregorian date. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor((y >= 0 ? y : y - 399) / 400);
  const yoe = y - era * 400;
  const mp = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Gregorian date for a serial day number (inverse of daysFromCivil). */
function civilFromDays(serial: number): GregorianDate {
  const z = serial + 719468;
  const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return { year: month <= 2 ? y + 1 : y, month, day };
}

const ANCHOR_SERIAL = daysFromCivil(
  ANCHOR_GREGORIAN.year,
  ANCHOR_GREGORIAN.month,
  ANCHOR_GREGORIAN.day,
);

/** Serial day of Farvardin 1 of the given Jalali year. */
function jalaliNewYearSerial(jalaliYear: number): number {
  if (jalaliYear === ANCHOR_JALALI_YEAR) return ANCHOR_SERIAL;
  const from = Math.min(jalaliYear, ANCHOR_JALALI_YEAR);
  const to = Math.max(jalaliYear, ANCHOR_JALALI_YEAR);
  let days = 0;
  let year = from;
  while (year < to) {
    // Whole 33-year cycles (8 leaps each) in one step.
    const cycleYears = Math.min(33, to - year);
    if (cycleYears === 33) {
      days += 33 * 365 + 8;
      year += 33;
    } else {
      days += isLeapJalaliYear(year) ? 366 : 365;
      year += 1;
    }
  }
  return jalaliYear > ANCHOR_JALALI_YEAR ? ANCHOR_SERIAL + days : ANCHOR_SERIAL - days;
}

/** Convert a Gregorian date to Jalali. Inputs are assumed valid. */
export function gregorianToJalali(date: GregorianDate): JalaliDate {
  const serial = daysFromCivil(date.year, date.month, date.day);
  let year = ANCHOR_JALALI_YEAR;
  while (serial < jalaliNewYearSerial(year)) year -= 1;
  while (serial >= jalaliNewYearSerial(year + 1)) year += 1;
  let remaining = serial - jalaliNewYearSerial(year);
  let month = 1;
  for (;;) {
    const length = jalaliMonthLength(year, month);
    if (remaining < length) break;
    remaining -= length;
    month += 1;
  }
  return { year, month, day: remaining + 1 };
}

/** Convert a Jalali date to Gregorian. Inputs are assumed valid. */
export function jalaliToGregorian(date: JalaliDate): GregorianDate {
  let serial = jalaliNewYearSerial(date.year);
  for (let month = 1; month < date.month; month += 1) {
    serial += jalaliMonthLength(date.year, month);
  }
  serial += date.day - 1;
  return civilFromDays(serial);
}

/**
 * Weekday index for a Jalali date, Saturday = 0 … Friday = 6 (the
 * column order of a Jalali month grid).
 */
export function jalaliWeekdayIndex(date: JalaliDate): number {
  const gregorian = jalaliToGregorian(date);
  const serial = daysFromCivil(gregorian.year, gregorian.month, gregorian.day);
  // Serial 0 (1970-01-01) was a Thursday; with Sunday = 0 that is 4.
  const sundayFirst = (((serial % 7) + 7) % 7 + 4) % 7;
  return (sundayFirst + 1) % 7;
}

/** Shift a Jalali year/month by whole months (for picker navigation). */
export function addJalaliMonths(
  jalaliYear: number,
  month: number,
  deltaMonths: number,
): { year: number; month: number } {
  const total = jalaliYear * 12 + (month - 1) + Math.trunc(deltaMonths);
  const year = Math.floor(total / 12);
  return { year, month: total - year * 12 + 1 };
}

// --- Gregorian `YYYY-MM-DD` date keys ---------------------------------------

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse a `YYYY-MM-DD` key into its parts, or null when malformed. */
export function parseDateKey(key: string): GregorianDate | null {
  const match = DATE_KEY_RE.exec(key);
  if (!match) return null;
  const year = Number.parseInt(match[1] ?? '', 10);
  const month = Number.parseInt(match[2] ?? '', 10);
  const day = Number.parseInt(match[3] ?? '', 10);
  if (month < 1 || month > 12 || day < 1 || day > gregorianMonthLength(year, month)) {
    return null;
  }
  return { year, month, day };
}

/** Whether a value is a real Gregorian calendar date in `YYYY-MM-DD` form. */
export function isValidDateKey(value: unknown): value is string {
  return typeof value === 'string' && parseDateKey(value) !== null;
}

/** Format Gregorian parts as a zero-padded `YYYY-MM-DD` key. */
export function formatDateKey(parts: GregorianDate): string {
  const y = String(Math.trunc(parts.year)).padStart(4, '0');
  const m = String(Math.trunc(parts.month)).padStart(2, '0');
  const d = String(Math.trunc(parts.day)).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** The local calendar date key for a Date instance. */
export function dateKeyFromDate(date: Date): string {
  return formatDateKey({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() });
}

/** Today's local date key. */
export function todayDateKey(now: Date = new Date()): string {
  return dateKeyFromDate(now);
}

/** The `HH:MM` local wall-clock time for a Date instance. */
export function timeKeyFromDate(date: Date): string {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

/** Add (or subtract) whole days to a date key; invalid keys pass through. */
export function addDaysToDateKey(key: string, days: number): string {
  const parsed = parseDateKey(key);
  if (!parsed) return key;
  const serial = daysFromCivil(parsed.year, parsed.month, parsed.day) + Math.trunc(days);
  return formatDateKey(civilFromDays(serial));
}

/** Jalali date for a Gregorian date key, or null when the key is invalid. */
export function jalaliFromDateKey(key: string): JalaliDate | null {
  const parsed = parseDateKey(key);
  return parsed ? gregorianToJalali(parsed) : null;
}

/** Gregorian date key for a Jalali date. Inputs are assumed valid. */
export function dateKeyFromJalali(date: JalaliDate): string {
  return formatDateKey(jalaliToGregorian(date));
}

// --- Persian display formatting ----------------------------------------------

/** Month title for pickers, e.g. «دی ۱۴۰۳». */
export function formatJalaliMonth(jalaliYear: number, month: number): string {
  const name = JALALI_MONTH_NAMES[month - 1] ?? '';
  return `${name} ${persianDigits(String(Math.trunc(jalaliYear)))}`;
}

/** Short Jalali date, e.g. «۱۲ دی ۱۴۰۳». Empty string for invalid keys. */
export function formatJalaliShort(key: string): string {
  const jalali = jalaliFromDateKey(key);
  if (!jalali) return '';
  const name = JALALI_MONTH_NAMES[jalali.month - 1] ?? '';
  return `${persianDigits(String(jalali.day))} ${name} ${persianDigits(String(jalali.year))}`;
}

/** Full Jalali date, e.g. «چهارشنبه ۱ فروردین ۱۴۰۳» with the weekday. */
export function formatJalaliDate(key: string, withWeekday = false): string {
  const jalali = jalaliFromDateKey(key);
  if (!jalali) return '';
  const name = JALALI_MONTH_NAMES[jalali.month - 1] ?? '';
  const body = `${persianDigits(String(jalali.day))} ${name} ${persianDigits(String(jalali.year))}`;
  if (!withWeekday) return body;
  const weekday = JALALI_WEEKDAYS[jalaliWeekdayIndex(jalali)] ?? '';
  return weekday ? `${weekday} ${body}` : body;
}

const TIME_KEY_RE = /^(\d{2}):(\d{2})$/;

/** Whether a value is a valid 24-hour `HH:MM` time key. */
export function isValidTimeKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = TIME_KEY_RE.exec(value);
  if (!match) return false;
  const hour = Number.parseInt(match[1] ?? '', 10);
  const minute = Number.parseInt(match[2] ?? '', 10);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

/** Persian-digit display for an `HH:MM` key, e.g. «۱۷:۰۰». Empty when invalid. */
export function formatTimeFa(timeKey: string): string {
  if (!isValidTimeKey(timeKey)) return '';
  const [hour = '00', minute = '00'] = timeKey.split(':');
  return `${persianDigits(hour)}:${persianDigits(minute)}`;
}
