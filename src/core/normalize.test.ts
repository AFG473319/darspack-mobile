import { describe, expect, it } from 'vitest';

import { latinDigits, matchKey, normalize, persianDigits } from './normalize';

// Mirrors desktop tests/test_normalize.py CASES.
const CASES: Array<[string, string]> = [
  ['ریاضی', 'ریاضی'], // already clean
  ['ر\u064Aاض\u064A نهم', 'ریاضی نهم'], // Arabic ي → Persian ی
  ['\u0643اربرگ', 'کاربرگ'], // Arabic ك → Persian ک
  ['فصل ۳', 'فصل 3'], // Persian digit → Latin
  ['فصل ٤', 'فصل 4'], // Arabic-Indic digit → Latin
  ['نمونه\u200Cسوال', 'نمونه سوال'], // ZWNJ treated as space
  ['ریاضی   نهم', 'ریاضی نهم'], // collapsed spaces
  ['  جزوه  ', 'جزوه'], // stripped
  ['جزءُ', 'جزء'], // diacritics removed
];

const ZWNJ = '\u200C'; // نیم‌فاصله — written as an escape so counts are unambiguous

// Mirrors desktop MORE_CASES.
const MORE_CASES: Array<[string, string]> = [
  ['ج\u0640\u0640\u0640زوه', 'جزوه'], // tatweel (کشیده) removed
  ['\u0645\u0643تب\u0629', 'مکتبه'], // Arabic ة → ه (plus ك → ک)
  ['ریاضی\n\tنهم', 'ریاضی نهم'], // tabs/newlines collapse, not just spaces
  [ZWNJ + 'ریاضی' + ZWNJ, 'ریاضی'], // edge ZWNJ → space → stripped
  ['نمونه' + ZWNJ + ZWNJ + 'سوال', 'نمونه سوال'], // double ZWNJ collapses
];

describe('normalize', () => {
  it('matches the desktop table', () => {
    for (const [raw, expected] of CASES) {
      expect(normalize(raw), `normalize(${JSON.stringify(raw)})`).toBe(expected);
    }
  });

  it('matches the extended desktop table', () => {
    for (const [raw, expected] of MORE_CASES) {
      expect(normalize(raw), `normalize(${JSON.stringify(raw)})`).toBe(expected);
    }
  });

  it('removes all Arabic diacritics', () => {
    // Fatha, Kasra, Damma, Tanwin (Fath/Damm/Kasr), Shadda, Sukun
    const raw = 'دَرْسٌ مُهِمٌّ وَمُفِيدٌ';
    expect(normalize(raw)).toBe('درس مهم ومف\u06CCد');
  });

  it('treats null/undefined/empty as empty', () => {
    expect(normalize(null)).toBe('');
    expect(normalize(undefined)).toBe('');
    expect(normalize('')).toBe('');
    expect(matchKey(null)).toBe('');
    expect(matchKey('   \t\n  ')).toBe('');
    expect(latinDigits('')).toBe('');
    expect(persianDigits('')).toBe('');
    expect(latinDigits(null)).toBe('');
    expect(persianDigits(undefined)).toBe('');
  });
});

describe('matchKey', () => {
  it('casefolds Latin text', () => {
    expect(matchKey('Algebra.PDF')).toBe('algebra.pdf');
  });

  it('makes Arabic-typed query and Persian name meet', () => {
    // «رياضي» typed with Arabic ي (U+064A) must key the same as «ریاضی».
    const arabicYeh = 'ر\u064Aاض\u064A';
    expect(matchKey(arabicYeh)).toBe(matchKey('ریاضی'));
    expect(normalize(arabicYeh)).toBe('ریاضی');
  });
});

describe('digit conversions', () => {
  it('round-trip Persian and Latin digits', () => {
    expect(persianDigits('1405')).toBe('۱۴۰۵');
    expect(latinDigits('۱۴۰۵')).toBe('1405');
    expect(latinDigits('٤٥٦')).toBe('456');
  });

  it('converts every digit of both tables to Latin', () => {
    expect(latinDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
    expect(latinDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
  });

  it('persianDigits only touches Latin digits', () => {
    // Documented scope of the display helper: an Arabic-Indic digit
    // passes through unchanged (pinned in the desktop tests).
    expect(persianDigits('٤')).toBe('٤');
  });
});
