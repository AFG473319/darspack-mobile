import { describe, expect, it } from 'vitest';

import type { LibraryFile } from '../core/types';
import { classifyLimitIssue,
  canonicalSubject,
  draftFromFile,
  parseChapterLesson,
  parseTags,
  subjectChoices,
  suggestionDraft,
} from './classify';
import { DEFAULT_SUBJECTS } from '../core/suggest';

function file(partial: Partial<LibraryFile> & { id: number; name: string }): LibraryFile {
  return {
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 100,
    available: true,
    ...partial,
  };
}

describe('suggestionDraft', () => {
  it('pre-fills subject/chapter/kind from the filename', () => {
    const draft = suggestionDraft('نمونه سوال ریاضی فصل 3.pdf', DEFAULT_SUBJECTS);
    expect(draft.subject).toBe('ریاضی');
    expect(draft.chapter).toBe(3);
    expect(draft.kind).toBe('نمونه\u200Cسوال');
    expect(draft.name).toBe('نمونه سوال ریاضی فصل 3.pdf');
  });

  it('leaves unrelated names unclassified in the draft (kind defaults to سایر)', () => {
    const draft = suggestionDraft('IMG_20260101.jpg', DEFAULT_SUBJECTS);
    expect(draft.subject).toBeNull();
    expect(draft.kind).toBe('سایر');
    expect(draft.chapter).toBeNull();
  });
});

describe('draftFromFile', () => {
  it('copies the stored record including tags and school year', () => {
    const draft = draftFromFile(file({
      id: 1,
      name: 'a.pdf',
      subject: 'فارسی',
      chapter: 1,
      kind: 'جزوه',
      tags: ['تابع'],
      note: 'یادداشت',
      schoolYear: '۱۴۰۴-۱۴۰۵',
    }));
    expect(draft).toEqual({
      subject: 'فارسی',
      chapter: 1,
      lesson: null,
      kind: 'جزوه',
      tags: ['تابع'],
      note: 'یادداشت',
      schoolYear: '۱۴۰۴-۱۴۰۵',
      name: 'a.pdf',
    });
  });
});

describe('subjectChoices', () => {
  it('starts with the defaults and appends custom subjects once', () => {
    const choices = subjectChoices([
      file({ id: 1, name: 'a.pdf', subject: 'شیمی' }),
      file({ id: 2, name: 'b.pdf', subject: 'شیمی' }),
      file({ id: 3, name: 'c.pdf', subject: 'ریاضی' }),
      file({ id: 4, name: 'd.pdf' }),
    ]);
    expect(choices.slice(0, DEFAULT_SUBJECTS.length)).toEqual(DEFAULT_SUBJECTS);
    expect(choices.filter((s) => s === 'شیمی')).toHaveLength(1);
    expect(choices).toContain('شیمی');
  });
});

describe('parseChapterLesson / parseTags', () => {
  it('accepts Persian and Latin digits, rejects empty/garbage', () => {
    expect(parseChapterLesson('۳')).toBe(3);
    expect(parseChapterLesson('12')).toBe(12);
    expect(parseChapterLesson('')).toBeNull();
    expect(parseChapterLesson('۰')).toBeNull();
    expect(parseChapterLesson('٤')).toBe(4);
    // desktop spinbox bound is 40
    expect(parseChapterLesson('40')).toBe(40);
    expect(parseChapterLesson('41')).toBeNull();
  });

  it('canonicalSubject reuses the known spelling for the same match key', () => {
    const arabicYa = 'ر\u064Aاض\u064A'; // رياضي with Arabic ي
    expect(canonicalSubject(arabicYa, ['ریاضی'])).toBe('ریاضی');
    expect(canonicalSubject('  شیمی  ', ['ریاضی'])).toBe('شیمی');
    expect(canonicalSubject('ریاضی', ['ریاضی'])).toBe('ریاضی');
  });

  it('splits tags on Latin and Persian commas, dedupes by match key', () => {
    expect(parseTags('تابع, ریاضی، تابع, ')).toEqual(['تابع', 'ریاضی']);
    expect(parseTags('')).toEqual([]);
  });
});

describe('classifyLimitIssue', () => {
  const base = { name: 'a.pdf', subject: 'ریاضی', schoolYear: '1403-1404', note: 'یادداشت', tags: ['تابع'] };
  it('accepts values inside every cap and flags values above caps', () => {
    expect(classifyLimitIssue(base)).toBeNull();
    expect(classifyLimitIssue({ ...base, note: 'n'.repeat(4097) })).toBe('note');
    expect(classifyLimitIssue({ ...base, tags: Array.from({ length: 33 }, (_, i) => `t${i}`) })).toBe('tagsCount');
    expect(classifyLimitIssue({ ...base, tags: ['x'.repeat(129)] })).toBe('tagLength');
    expect(classifyLimitIssue({ ...base, name: 'n'.repeat(1025) })).toBe('name');
    expect(classifyLimitIssue({ ...base, subject: 's'.repeat(257) })).toBe('subject');
    expect(classifyLimitIssue({ ...base, schoolYear: 'y'.repeat(257) })).toBe('schoolYear');
  });
});
