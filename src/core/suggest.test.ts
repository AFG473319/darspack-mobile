import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SUBJECTS,
  WORD_NUMBERS,
  suggestFromFilename,
} from './suggest';

// Mirrors desktop tests/test_hashing_suggest.py (suggest half only —
// the SQLite learned-hint tests are not portable and are skipped).

const EXAM = 'نمونه\u200Cسوال'; // نمونه‌سوال with ZWNJ, canonical kind

describe('suggestFromFilename', () => {
  it('handles the full case', () => {
    expect(suggestFromFilename('نمونه سوال ریاضی نهم فصل 3')).toEqual({
      subject: 'ریاضی',
      chapter: 3,
      lesson: null,
      kind: EXAM,
      grade: 'نهم',
    });
  });

  it('finds the subject through Arabic ي in the filename', () => {
    // «رياضي» typed with Arabic ي (U+064A) still suggests «ریاضی».
    const out = suggestFromFilename('نمونه سوال ر\u064Aاض\u064A نهم فصل 3');
    expect(out.subject).toBe('ریاضی');
    expect(out.chapter).toBe(3);
    expect(out.kind).toBe(EXAM);
    expect(out.grade).toBe('نهم');
  });

  it('handles word-number chapters and ZWNJ kind words', () => {
    // «علوم» alone is no longer a subject (canonical «علوم تجربی» only,
    // design decision 2026-10-24) — a bare «علوم» filename gets null.
    let out = suggestFromFilename('جزوه علوم فصل پنج');
    expect(out.chapter).toBe(5);
    expect(out.kind).toBe('جزوه');
    expect(out.subject).toBeNull();

    out = suggestFromFilename('نمونه\u200Cسوال عربی فصل ۷'); // ZWNJ + Persian digit
    expect(out.kind).toBe(EXAM);
    expect(out.subject).toBe('عربی');
    expect(out.chapter).toBe(7);
  });

  it('returns all-null for an unrelated name', () => {
    expect(suggestFromFilename('IMG_20260101_1234')).toEqual({
      subject: null,
      chapter: null,
      lesson: null,
      kind: null,
      grade: null,
    });
  });

  it('matches subjects/kinds typed with Arabic letters', () => {
    const out = suggestFromFilename('\u0643اربرگ فارس\u064A'); // Arabic ك and ي
    expect(out.kind).toBe('کاربرگ');
    expect(out.subject).toBe('فارسی');
  });

  it('prefers the longest subject: علوم تجربی wins', () => {
    expect(suggestFromFilename('جزوه علوم تجربی فصل 3').subject).toBe('علوم تجربی');
    expect(DEFAULT_SUBJECTS).toContain('علوم تجربی');
    expect(DEFAULT_SUBJECTS).not.toContain('علوم');
  });

  it('honors a custom subject list', () => {
    expect(suggestFromFilename('جزوه فیزیک فصل 2', ['فیزیک']).subject).toBe('فیزیک');
    // a subject outside the list never matches
    expect(suggestFromFilename('جزوه ریاضی فصل 2', ['فیزیک']).subject).toBeNull();
    // longest-match-first also protects a custom list holding both spellings
    expect(
      suggestFromFilename('جزوه علوم تجربی فصل 2', ['علوم', 'علوم تجربی']).subject,
    ).toBe('علوم تجربی');
  });

  it('an explicitly empty subject list matches nothing', () => {
    expect(suggestFromFilename('جزوه ریاضی فصل 2', []).subject).toBeNull();
  });

  it('respects the chapter bound', () => {
    expect(suggestFromFilename('تکلیف ریاضی فصل 40').chapter).toBe(40);
    expect(suggestFromFilename('تکلیف ریاضی فصل 41').chapter).toBeNull();
    expect(suggestFromFilename('جزوه علوم فصل یازده').chapter).toBe(11);
  });

  it('first kind hint in list order wins', () => {
    // «نمونه سوال» and «جزوه» both appear — dict order decides.
    expect(suggestFromFilename('نمونه سوال جزوه ریاضی').kind).toBe(EXAM);
  });

  it('parses درس into lesson, separately from chapter', () => {
    let out = suggestFromFilename('فارسی درس 3');
    expect(out.lesson).toBe(3);
    expect(out.chapter).toBeNull();

    out = suggestFromFilename('جزوه ریاضی درس دو فصل 5');
    expect(out.lesson).toBe(2);
    expect(out.chapter).toBe(5);

    expect(suggestFromFilename('کاربرگ عربی درس سه').lesson).toBe(3);
  });

  it('recognizes the newer kind keywords', () => {
    for (const name of ['تست ریاضی', 'بانک سوال فیزیک', 'سوالات فصل 2']) {
      expect(suggestFromFilename(name).kind, name).toBe(EXAM);
    }
    for (const name of ['مرور فصل 3', 'جمع بندی علوم تجربی', 'فرمول های ریاضی']) {
      expect(suggestFromFilename(name).kind, name).toBe('جزوه');
    }
  });

  it('suggests grade hints', () => {
    expect(suggestFromFilename('نمونه سوال ریاضی هشتم').grade).toBe('هشتم');
    expect(suggestFromFilename('کاربرگ هفتم').grade).toBe('هفتم');
    expect(suggestFromFilename('جزوه بدون پایه').grade).toBeNull();
  });

  // --- pinned desktop quirks (⚖️): ported faithfully, not "fixed" here.
  // Desktop tests pin these on purpose: change them only together with
  // their tests, on purpose.

  it('quirk: فصل 123 becomes chapter 12 (first two digits)', () => {
    expect(suggestFromFilename('جزوه ریاضی فصل 123').chapter).toBe(12);
  });

  it('quirk: فصل 0 stays 0', () => {
    expect(suggestFromFilename('جزوه ریاضی فصل 0').chapter).toBe(0);
  });

  it('quirk: word numbers match inside longer words, dict order first', () => {
    // «فصل دوازده» hits «فصل دو» first → 2, never 12; same for درس.
    expect(suggestFromFilename('جزوه علوم فصل دوازده').chapter).toBe(2);
    expect(suggestFromFilename('کاربرگ عربی درس دوازده').lesson).toBe(2);
    expect(suggestFromFilename('جزوه ریاضی فصل یکم').chapter).toBe(1);
  });

  it('quirk: subject matches inside a longer word', () => {
    expect(suggestFromFilename('برنامه هنرستان').subject).toBe('هنر');
  });

  it('WORD_NUMBERS covers one through twelve', () => {
    expect(WORD_NUMBERS['یک']).toBe(1);
    expect(WORD_NUMBERS['دوازده']).toBe(12);
  });
});
