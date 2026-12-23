import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SUBJECTS,
  WORD_NUMBERS,
  isHintStopword,
  loadHintsFromVotes,
  suggestFromFilename,
  voteHint,
} from './suggest';
import type { HintVotes, LearnedHint } from './suggest';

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
    // «علوم» alone is not a subject name (canonical «علوم تجربی» only),
    // but it is a shared alias: a bare «علوم» filename suggests the
    // canonical name, the same answer content detection gives.
    let out = suggestFromFilename('جزوه علوم فصل پنج');
    expect(out.chapter).toBe(5);
    expect(out.kind).toBe('جزوه');
    expect(out.subject).toBe('علوم تجربی');
    // an alias never overrides a custom vocabulary lacking its canonical
    expect(suggestFromFilename('جزوه علوم فصل پنج', ['فیزیک']).subject).toBeNull();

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

  // --- whole-word matching (classification accuracy rules).
  // Subjects and chapter/lesson numbers only match as whole words;
  // word numbers are tried longest-first and include ordinals.

  it('فصل 123 is no chapter (a number must end after two digits)', () => {
    expect(suggestFromFilename('جزوه ریاضی فصل 123').chapter).toBeNull();
  });

  it('فصل 0 is no chapter', () => {
    expect(suggestFromFilename('جزوه ریاضی فصل 0').chapter).toBeNull();
  });

  it('word numbers match whole words, longest first, ordinals included', () => {
    expect(suggestFromFilename('جزوه علوم فصل دوازده').chapter).toBe(12);
    expect(suggestFromFilename('کاربرگ عربی درس دوازده').lesson).toBe(12);
    expect(suggestFromFilename('جزوه ریاضی فصل یکم').chapter).toBe(1);
    expect(suggestFromFilename('جزوه ریاضی فصل سوم').chapter).toBe(3);
    expect(suggestFromFilename('کاربرگ عربی درس دوم').lesson).toBe(2);
    // a label glued to a letter never matches («فصلنامه»)
    expect(suggestFromFilename('جزوه ریاضی فصلنامه 3').chapter).toBeNull();
  });

  it('subjects match whole words only', () => {
    expect(suggestFromFilename('برنامه هنرستان').subject).toBeNull();
    expect(suggestFromFilename('جزوه هنر فصل 2').subject).toBe('هنر');
  });

  it('learned hints fire only with a lead of at least two', () => {
    const learned = { 'ردایی': { subject: 'ریاضی', hits: 2 } };
    expect(suggestFromFilename('جزوه ردایی', undefined, learned).subject).toBe('ریاضی');
    const weak = { 'ردایی': { subject: 'ریاضی', hits: 1 } };
    expect(suggestFromFilename('جزوه ردایی', undefined, weak).subject).toBeNull();
  });

  it('science subjects beyond the junior-high list are recognized', () => {
    expect(suggestFromFilename('فصل اول شیمی نهم').subject).toBe('شیمی');
    expect(suggestFromFilename('فصل اول شیمی نهم').chapter).toBe(1);
    expect(suggestFromFilename('جزوه فیزیک دهم').subject).toBe('فیزیک');
    expect(suggestFromFilename('جزوه زیست دهم').subject).toBe('زیست‌شناسی');
    expect(suggestFromFilename('جزوه سبک زندگی').subject).toBe('تفکر و سبک زندگی');
    expect(DEFAULT_SUBJECTS).not.toContain('کارگاه');
  });

  it('WORD_NUMBERS covers one through twelve', () => {
    expect(WORD_NUMBERS['یک']).toBe(1);
    expect(WORD_NUMBERS['دوازده']).toBe(12);
  });
});

describe('learned hint votes', () => {
  it('noise tokens never vote', () => {
    for (const noise of ['فصل', 'نهم', 'img', '2026', 'نمونه', 'دوازده']) {
      expect(isHintStopword(noise)).toBe(true);
    }
    let votes: HintVotes = {};
    votes = voteHint(votes, 'فصل', 'ریاضی');
    votes = voteHint(votes, 'IMG_2026', 'ریاضی');
    expect(loadHintsFromVotes(votes)).toEqual({});
  });

  it('keeps per-subject tallies and reports the leader margin', () => {
    let votes: HintVotes = {};
    votes = voteHint(votes, 'ردایی', 'ریاضی');
    votes = voteHint(votes, 'ردایی', 'ریاضی');
    expect(loadHintsFromVotes(votes)['ردایی']).toEqual({ subject: 'ریاضی', hits: 2 });
    votes = voteHint(votes, 'ردایی', 'فارسی');
    // 2 vs 1: ریاضی still leads, by one — below the suggest threshold
    expect(loadHintsFromVotes(votes)['ردایی']).toEqual({ subject: 'ریاضی', hits: 1 });
    votes = voteHint(votes, 'ردایی', 'فارسی');
    // a tie suggests nothing
    expect(loadHintsFromVotes(votes)['ردایی']).toBeUndefined();
    votes = voteHint(votes, 'ردایی', 'فارسی');
    votes = voteHint(votes, 'ردایی', 'فارسی');
    expect(loadHintsFromVotes(votes)['ردایی']).toEqual({ subject: 'فارسی', hits: 2 });
  });

  it('does not lose prototype keys to the prototype chain', () => {
    expect(isHintStopword('toString')).toBe(false);
    expect(isHintStopword('constructor')).toBe(false);
    const out: Record<string, LearnedHint> = loadHintsFromVotes(
      JSON.parse('{"__proto__": {"ریاضی": 5}}'),
    );
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true);
    expect(out['__proto__']).toEqual({ subject: 'ریاضی', hits: 5 });
  });
});
