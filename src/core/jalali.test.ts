import { describe, expect, it } from 'vitest';

import {
  addDaysToDateKey,
  addJalaliMonths,
  dateKeyFromDate,
  dateKeyFromJalali,
  formatJalaliDate,
  formatJalaliMonth,
  formatJalaliShort,
  formatTimeFa,
  gregorianToJalali,
  isLeapJalaliYear,
  isValidDateKey,
  isValidTimeKey,
  jalaliFromDateKey,
  jalaliMonthLength,
  jalaliToGregorian,
  jalaliWeekdayIndex,
} from './jalali';

describe('gregorianToJalali anchors', () => {
  it('maps Nowruz dates to Farvardin 1', () => {
    expect(gregorianToJalali({ year: 2024, month: 3, day: 20 })).toEqual({ year: 1403, month: 1, day: 1 });
    expect(gregorianToJalali({ year: 2025, month: 3, day: 20 })).toEqual({ year: 1404, month: 1, day: 1 });
    expect(gregorianToJalali({ year: 2026, month: 3, day: 21 })).toEqual({ year: 1405, month: 1, day: 1 });
    expect(gregorianToJalali({ year: 2021, month: 3, day: 21 })).toEqual({ year: 1400, month: 1, day: 1 });
    expect(gregorianToJalali({ year: 2023, month: 3, day: 21 })).toEqual({ year: 1402, month: 1, day: 1 });
  });

  it('maps the day before Nowruz to Esfand 29 or 30', () => {
    // 1399 and 1404 are leap years; 1402 is not.
    expect(gregorianToJalali({ year: 2021, month: 3, day: 20 })).toEqual({ year: 1399, month: 12, day: 30 });
    expect(gregorianToJalali({ year: 2026, month: 3, day: 20 })).toEqual({ year: 1404, month: 12, day: 30 });
    expect(gregorianToJalali({ year: 2024, month: 3, day: 19 })).toEqual({ year: 1402, month: 12, day: 29 });
  });

  it('converts a mid-year date', () => {
    expect(gregorianToJalali({ year: 2024, month: 9, day: 22 })).toEqual({ year: 1403, month: 7, day: 1 });
  });
});

describe('jalaliToGregorian', () => {
  it('maps Farvardin 1 back to the Nowruz Gregorian dates', () => {
    expect(jalaliToGregorian({ year: 1403, month: 1, day: 1 })).toEqual({ year: 2024, month: 3, day: 20 });
    expect(jalaliToGregorian({ year: 1404, month: 1, day: 1 })).toEqual({ year: 2025, month: 3, day: 20 });
    expect(jalaliToGregorian({ year: 1400, month: 1, day: 1 })).toEqual({ year: 2021, month: 3, day: 21 });
  });

  it('round-trips every day of several Jalali years', () => {
    for (const year of [1399, 1400, 1403, 1404, 1408]) {
      for (let month = 1; month <= 12; month += 1) {
        const length = jalaliMonthLength(year, month);
        for (const day of [1, Math.ceil(length / 2), length]) {
          const jalali = { year, month, day };
          expect(gregorianToJalali(jalaliToGregorian(jalali))).toEqual(jalali);
        }
      }
    }
  });
});

describe('leap years and month lengths', () => {
  it('flags the leap years of the current cycle', () => {
    expect(isLeapJalaliYear(1399)).toBe(true);
    expect(isLeapJalaliYear(1400)).toBe(false);
    expect(isLeapJalaliYear(1403)).toBe(false);
    expect(isLeapJalaliYear(1404)).toBe(true);
    expect(isLeapJalaliYear(1408)).toBe(true);
    expect(isLeapJalaliYear(1412)).toBe(true);
  });

  it('gives month lengths 31/31/30/29-30', () => {
    expect(jalaliMonthLength(1403, 1)).toBe(31);
    expect(jalaliMonthLength(1403, 6)).toBe(31);
    expect(jalaliMonthLength(1403, 7)).toBe(30);
    expect(jalaliMonthLength(1403, 11)).toBe(30);
    expect(jalaliMonthLength(1403, 12)).toBe(29);
    expect(jalaliMonthLength(1404, 12)).toBe(30);
    expect(jalaliMonthLength(1403, 13)).toBe(0);
  });
});

describe('weekday index (Saturday first)', () => {
  it('knows 1403-01-01 was a Wednesday', () => {
    // Wednesday is index 4 in a Saturday-first week.
    expect(jalaliWeekdayIndex({ year: 1403, month: 1, day: 1 })).toBe(4);
    expect(formatJalaliDate('2024-03-20', true)).toBe('چهارشنبه ۱ فروردین ۱۴۰۳');
  });

  it('advances by one per day and wraps at Saturday', () => {
    // 2024-03-23 was a Saturday.
    expect(jalaliWeekdayIndex({ year: 1403, month: 1, day: 4 })).toBe(0);
    expect(jalaliWeekdayIndex({ year: 1403, month: 1, day: 5 })).toBe(1);
  });
});

describe('date keys', () => {
  it('validates real calendar dates only', () => {
    expect(isValidDateKey('2024-02-29')).toBe(true);
    expect(isValidDateKey('2023-02-29')).toBe(false);
    expect(isValidDateKey('2024-13-01')).toBe(false);
    expect(isValidDateKey('2024-00-10')).toBe(false);
    expect(isValidDateKey('2024-3-20')).toBe(false);
    expect(isValidDateKey('not-a-date')).toBe(false);
    expect(isValidDateKey(null)).toBe(false);
    expect(isValidDateKey(20240320)).toBe(false);
  });

  it('adds days across month and year boundaries', () => {
    expect(addDaysToDateKey('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDaysToDateKey('2023-02-28', 1)).toBe('2023-03-01');
    expect(addDaysToDateKey('2024-12-31', 1)).toBe('2025-01-01');
    expect(addDaysToDateKey('2025-01-01', -1)).toBe('2024-12-31');
    expect(addDaysToDateKey('garbage', 3)).toBe('garbage');
  });

  it('builds keys from local Date parts', () => {
    expect(dateKeyFromDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });

  it('converts between keys and Jalali dates', () => {
    expect(jalaliFromDateKey('2024-03-20')).toEqual({ year: 1403, month: 1, day: 1 });
    expect(jalaliFromDateKey('junk')).toBeNull();
    expect(dateKeyFromJalali({ year: 1403, month: 1, day: 1 })).toBe('2024-03-20');
    expect(dateKeyFromJalali({ year: 1404, month: 12, day: 30 })).toBe('2026-03-20');
  });
});

describe('Jalali month arithmetic', () => {
  it('crosses year boundaries', () => {
    expect(addJalaliMonths(1403, 12, 1)).toEqual({ year: 1404, month: 1 });
    expect(addJalaliMonths(1403, 1, -1)).toEqual({ year: 1402, month: 12 });
    expect(addJalaliMonths(1403, 6, 14)).toEqual({ year: 1404, month: 8 });
  });
});

describe('Persian formatting', () => {
  it('formats short and full dates with Persian digits', () => {
    expect(formatJalaliShort('2024-03-20')).toBe('۱ فروردین ۱۴۰۳');
    expect(formatJalaliDate('2024-03-20')).toBe('۱ فروردین ۱۴۰۳');
    expect(formatJalaliShort('2025-01-01')).toBe('۱۲ دی ۱۴۰۳');
    expect(formatJalaliShort('junk')).toBe('');
  });

  it('formats month titles', () => {
    expect(formatJalaliMonth(1403, 10)).toBe('دی ۱۴۰۳');
    expect(formatJalaliMonth(1404, 1)).toBe('فروردین ۱۴۰۴');
  });

  it('formats and validates time keys', () => {
    expect(isValidTimeKey('17:05')).toBe(true);
    expect(isValidTimeKey('24:00')).toBe(false);
    expect(isValidTimeKey('9:30')).toBe(false);
    expect(isValidTimeKey(null)).toBe(false);
    expect(formatTimeFa('17:05')).toBe('۱۷:۰۵');
    expect(formatTimeFa('09:00')).toBe('۰۹:۰۰');
    expect(formatTimeFa('junk')).toBe('');
  });
});
