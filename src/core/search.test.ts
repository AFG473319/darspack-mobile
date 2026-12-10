import { describe, expect, it } from 'vitest';

import {
  countBySubject,
  searchFiles,
  tokenizeQuery,
  unclassifiedCount,
} from './search';
import type { FileKind, LibraryFile } from './types';

// Mirrors desktop tests/test_search.py over desktop's seed files,
// adapted to in-memory LibraryFile[] (subject kept as a name, or null).

const EXAM: FileKind = 'نمونه\u200Cسوال'; // canonical kind, with ZWNJ

function file(partial: Partial<LibraryFile> & { name: string }): LibraryFile {
  return {
    id: 0,
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 100,
    available: true,
    importedAt: '2026-10-24T12:00:00',
    ...partial,
  };
}

function seed(): LibraryFile[] {
  return [
    file({ id: 1, name: 'نمونه سوال ریاضی فصل 3.pdf', chapter: 3, kind: EXAM }),
    file({ id: 2, name: 'کاربرگ ریاضی فصل دو.pdf', chapter: 2, kind: 'کاربرگ' }),
    file({ id: 3, name: 'جزوه علوم تجربی.pdf', kind: 'جزوه' }),
    file({ id: 4, name: 'summary.PDF' }),
  ];
}

const names = (rows: LibraryFile[]): string[] => rows.map((r) => r.name);

/** Classify like the desktop dialogs do: set subject name (+ tags). */
function classify(
  files: LibraryFile[],
  id: number,
  subject: string,
  tags: string[] = [],
): LibraryFile[] {
  return files.map((f) => (f.id === id ? { ...f, subject, tags } : f));
}

describe('searchFiles — normalization', () => {
  it('Persian and Latin digits match equally in فصل phrases', () => {
    const files = seed();
    expect(names(searchFiles(files, 'فصل ۳'))).toEqual(names(searchFiles(files, 'فصل 3')));
    expect(names(searchFiles(files, 'فصل 3'))).toEqual(['نمونه سوال ریاضی فصل 3.pdf']);
  });

  it('Arabic ي matches Persian ی', () => {
    const files = seed();
    const arabic = 'ر\u064Aاض\u064A'; // رياضي with Arabic ي (U+064A)
    expect(names(searchFiles(files, arabic))).toEqual(names(searchFiles(files, 'ریاضی')));
  });

  it('casefolds Latin queries', () => {
    expect(names(searchFiles(seed(), 'SUMMARY'))).toEqual(['summary.PDF']);
  });

  it('a ZWNJ query finds the spaced name', () => {
    expect(names(searchFiles(seed(), 'نمونه\u200Cسوال'))).toEqual([
      'نمونه سوال ریاضی فصل 3.pdf',
    ]);
  });

  it('matches literal % and _ in names (no LIKE wildcards in memory)', () => {
    const files = [...seed(), file({ id: 5, name: '100%_sample.pdf' })];
    expect(names(searchFiles(files, '100%'))).toEqual(['100%_sample.pdf']);
  });

  it('finds punctuation-bearing names', () => {
    const files = [...seed(), file({ id: 5, name: 'جزوه ریاضی (نهم) [ویژه].pdf' })];
    expect(names(searchFiles(files, 'ریاضی (نهم)'))).toContain('جزوه ریاضی (نهم) [ویژه].pdf');
    expect(names(searchFiles(files, '[ویژه]'))).toContain('جزوه ریاضی (نهم) [ویژه].pdf');
  });
});

describe('searchFiles — surfaces (name, subject, tag, note, kind)', () => {
  it('subject word matches multiple files', () => {
    const got = names(searchFiles(seed(), 'ریاضی'));
    expect(new Set(got)).toEqual(
      new Set(['نمونه سوال ریاضی فصل 3.pdf', 'کاربرگ ریاضی فصل دو.pdf']),
    );
  });

  it('finds a file through its tag even when the name lacks the word', () => {
    const files = classify(seed(), 4, 'انگلیسی', ['امتحان']);
    expect(names(searchFiles(files, 'امتحان'))).toEqual(['summary.PDF']);
  });

  it('finds a file through its subject name', () => {
    const files = classify(seed(), 4, 'ریاضی');
    expect(names(searchFiles(files, 'ریاضی'))).toContain('summary.PDF');
  });

  it('note is searchable — and normalized too (deliberate vs desktop SQL)', () => {
    // Desktop matched the note as stored; the in-memory port matchKeys it,
    // so Arabic-typed words inside a note match a Persian query as well.
    const files = seed().map((f) =>
      f.id === 4 ? { ...f, note: 'از امتحان میانترم میاد' } : f,
    );
    expect(names(searchFiles(files, 'میانترم'))).toEqual(['summary.PDF']);

    const arabicNote = seed().map((f) =>
      f.id === 4 ? { ...f, note: 'از درس ر\u064Aاض\u064A میاد' } : f,
    );
    // «میاد» makes the note the only possible match; «ریاضی» alone would
    // also hit the two ریاضی-named seed files. The Arabic ي inside the
    // stored note must still match the Persian query.
    expect(names(searchFiles(arabicNote, 'ریاضی میاد'))).toEqual(['summary.PDF']);
  });

  it('kind word matches through the kind field, despite ZWNJ in the stored kind', () => {
    const files = seed().map((f) => (f.id === 4 ? { ...f, kind: 'کاربرگ' as FileKind } : f));
    expect(names(searchFiles(files, 'کاربرگ'))).toEqual([
      'کاربرگ ریاضی فصل دو.pdf',
      'summary.PDF',
    ]);

    const examKind = [...seed(), file({ id: 5, name: 'x.pdf', kind: EXAM })];
    expect(names(searchFiles(examKind, 'سوال'))).toContain('x.pdf');
    expect(names(searchFiles(examKind, 'نمونه'))).toContain('x.pdf');
  });

  it('matches a literal slash-bearing note', () => {
    const files = [...seed(), file({ id: 5, name: 'شیمی.pdf', note: '50%/x_y' })];
    expect(names(searchFiles(files, '50%/x_y'))).toEqual(['شیمی.pdf']);
  });
});

describe('searchFiles — multi-token AND', () => {
  it('reordered tokens find the same files', () => {
    const files = seed();
    expect(names(searchFiles(files, 'ریاضی نمونه سوال'))).toEqual(
      names(searchFiles(files, 'نمونه سوال ریاضی')),
    );
    expect(new Set(names(searchFiles(files, 'ریاضی نمونه سوال')))).toEqual(
      new Set(['نمونه سوال ریاضی فصل 3.pdf']),
    );
  });

  it('every token must match somewhere', () => {
    const files = seed();
    expect(names(searchFiles(files, 'ریاضی ناموجود'))).toEqual([]);
    expect(names(searchFiles(files, 'ریاضی فصل 3'))).toEqual([
      'نمونه سوال ریاضی فصل 3.pdf',
    ]);
  });

  it('each token may match a different surface (subject + tag)', () => {
    const files = classify(seed(), 4, 'ریاضی', ['امتحان']);
    expect(names(searchFiles(files, 'ریاضی امتحان'))).toEqual(['summary.PDF']);
  });

  it('pasted garbage never crashes and caps at 8 tokens', () => {
    const files = seed();
    expect(tokenizeQuery('کلمه '.repeat(50)).length).toBeLessThanOrEqual(8);
    expect(Array.isArray(searchFiles(files, 'کلمه '.repeat(50)))).toBe(true);
    expect(Array.isArray(searchFiles(files, 'ریاضی '.repeat(20)))).toBe(true);
    expect(names(searchFiles(files, '   '))).toEqual(names(searchFiles(files, '')));
  });

  it('an overlong token is truncated to 64 chars, not dropped', () => {
    const longStem = 'ط'.repeat(80);
    const files = [...seed(), file({ id: 5, name: `${longStem}.pdf` })];
    expect(tokenizeQuery('ط'.repeat(84))[0]?.text.length).toBe(64);
    expect(names(searchFiles(files, longStem + 'پایان'))).toEqual([`${longStem}.pdf`]);
  });
});

describe('searchFiles — structured فصل/درس phrases', () => {
  it('word-number chapter phrase matches the name', () => {
    expect(names(searchFiles(seed(), 'فصل دو'))).toEqual(['کاربرگ ریاضی فصل دو.pdf']);
  });

  it('فصل N finds files whose name lacks «فصل», via the chapter field', () => {
    const files = seed().map((f) => (f.id === 4 ? { ...f, chapter: 5 } : f));
    const got = new Set(names(searchFiles(files, 'فصل 5')));
    // the summary row comes from its chapter field (name has no فصل);
    // the ریاضی file is فصل 3, so the number must NOT drag it in
    expect(got).toEqual(new Set(['summary.PDF']));
    expect(new Set(names(searchFiles(files, 'فصل ۵')))).toEqual(got);
  });

  it('درس N finds files whose name lacks «درس», via the lesson field', () => {
    const files = seed().map((f) => (f.id === 4 ? { ...f, lesson: 3 } : f));
    expect(names(searchFiles(files, 'درس 3'))).toEqual(['summary.PDF']);
  });

  it('فصل and درس target their own fields', () => {
    const files = seed().map((f) => (f.id === 4 ? { ...f, lesson: 3 } : f));
    // «فصل 3» must NOT match a file whose LESSON is 3 — separate fields
    expect(names(searchFiles(files, 'فصل 3'))).not.toContain('summary.PDF');
  });

  it('chapter and lesson phrases combine (AND)', () => {
    const files = [...seed(), file({ id: 5, name: 'آزمون دوره ای.pdf', chapter: 3, lesson: 5 })];
    expect(names(searchFiles(files, 'فصل 3 درس 5'))).toContain('آزمون دوره ای.pdf');
    expect(names(searchFiles(files, 'فصل ۳ درس ۵'))).toContain('آزمون دوره ای.pdf');
  });

  it('tokenizer: lookahead rejects a number glued to a Persian letter', () => {
    const toks = tokenizeQuery('فصل ۳م');
    expect(toks.every((t) => t.num === null)).toBe(true);
    expect(new Set(toks.map((t) => t.text))).toEqual(new Set(['فصل', '3م']));
  });

  it('tokenizer: word numbers parse longest-first (فصل دوازده = 12)', () => {
    // unlike suggest's pinned «دو» quirk, the search regex alternation
    // here is ordered longest-first on purpose
    const toks = tokenizeQuery('فصل دوازده');
    expect(toks.some((t) => t.num === 12 && t.field === 'chapter')).toBe(true);
  });
});

describe('searchFiles — filters', () => {
  it('subjectName filter (in-memory subject filtering is by name)', () => {
    let files = classify(seed(), 4, 'علوم');
    expect(names(searchFiles(files, '', { subjectName: 'علوم' }))).toEqual(['summary.PDF']);

    // combined with a query: the query matches two files by name, the
    // filter narrows the result to the one classified under the subject
    files = classify(files, 1, 'ریاضی');
    expect(names(searchFiles(files, 'ریاضی'))).toHaveLength(2);
    expect(names(searchFiles(files, 'ریاضی', { subjectName: 'ریاضی' }))).toEqual([
      'نمونه سوال ریاضی فصل 3.pdf',
    ]);
  });

  it('subjectId alone does not filter in-memory data (documented)', () => {
    // Sample files have no subject ids; the LAN client sends subject_id
    // to the server. Here the id is accepted but ignored.
    const files = classify(seed(), 4, 'علوم');
    expect(names(searchFiles(files, '', { subjectId: 42 }))).toHaveLength(4);
  });

  it('kind filter', () => {
    expect(names(searchFiles(seed(), '', { kind: EXAM }))).toEqual([
      'نمونه سوال ریاضی فصل 3.pdf',
    ]);
    expect(names(searchFiles(seed(), 'ریاضی', { kind: 'جزوه' }))).toEqual([]);
  });

  it('unclassifiedOnly filter', () => {
    const files = seed();
    expect(searchFiles(files, '', { unclassifiedOnly: true })).toHaveLength(4);
    const classified = classify(files, 1, 'ریاضی');
    expect(searchFiles(classified, '', { unclassifiedOnly: true })).toHaveLength(3);
    expect(searchFiles(classified, '')).toHaveLength(4);
  });
});

describe('searchFiles — ranking', () => {
  it('empty query lists everything', () => {
    expect(searchFiles(seed(), '')).toHaveLength(4);
  });

  it('prefix match ranks before a contains match', () => {
    expect(names(searchFiles(seed(), 'جزوه'))[0]).toBe('جزوه علوم تجربی.pdf');
  });

  it('prefix rank beats recency', () => {
    const files = [
      file({ id: 1, name: 'جزوه قدیمی.pdf', importedAt: '2024-01-01T00:00:00' }),
      file({ id: 2, name: 'نمونه جزوه.pdf', importedAt: '2026-01-01T00:00:00' }),
    ];
    expect(names(searchFiles(files, 'جزوه'))).toEqual([
      'جزوه قدیمی.pdf',
      'نمونه جزوه.pdf',
    ]);
  });

  it('same rank orders newest first; missing importedAt sorts last', () => {
    const undated = file({ id: 3, name: 'فایل 2.pdf' });
    delete undated.importedAt;
    const files = [
      file({ id: 1, name: 'فایل 0.pdf', importedAt: '2026-10-24T10:00:00' }),
      file({ id: 2, name: 'فایل 1.pdf', importedAt: '2026-10-25T10:00:00' }),
      undated,
    ];
    expect(names(searchFiles(files, 'فایل'))).toEqual([
      'فایل 1.pdf',
      'فایل 0.pdf',
      'فایل 2.pdf',
    ]);
  });

  it('does not mutate the input array', () => {
    const files = seed();
    const before = names(files);
    searchFiles(files, 'ریاضی');
    expect(names(files)).toEqual(before);
  });
});

describe('helpers', () => {
  it('unclassifiedCount counts files without a subject', () => {
    expect(unclassifiedCount(seed())).toBe(4);
    expect(unclassifiedCount(classify(seed(), 1, 'ریاضی'))).toBe(3);
  });

  it('countBySubject counts per subject name, largest first, unclassified excluded', () => {
    const mixed = [
      file({ id: 1, name: 'a.pdf', subject: 'ریاضی' }),
      file({ id: 2, name: 'b.pdf', subject: 'ریاضی' }),
      file({ id: 3, name: 'c.pdf', subject: 'علوم تجربی' }),
      file({ id: 4, name: 'd.pdf' }),
    ];
    expect(countBySubject(mixed)).toEqual([
      { name: 'ریاضی', count: 2 },
      { name: 'علوم تجربی', count: 1 },
    ]);
    expect(countBySubject(seed())).toEqual([]);
  });
});
