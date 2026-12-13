import { describe, expect, it } from 'vitest';

import { parseCatalog, serializeCatalog } from './catalog';

describe('parseCatalog', () => {
  it('round-trips a catalog through serialize/parse', () => {
    const catalog = {
      files: [
        {
          id: 1,
          name: 'جزوه ریاضی.pdf',
          originalName: 'جزوه ریاضی.pdf',
          storedName: '1-جزوه ریاضی.pdf',
          subject: 'ریاضی',
          chapter: 2,
          lesson: 1,
          kind: 'جزوه' as const,
          size: 2048,
          hash: 'ab12',
          available: true,
          tags: ['تابع'],
          importedAt: '2026-09-18T08:30:00.000Z',
        },
      ],
      nextId: 2,
    };
    expect(parseCatalog(serializeCatalog(catalog))).toEqual(catalog);
  });

  it('reads missing/corrupt stores as an empty library', () => {
    expect(parseCatalog(null)).toEqual({ files: [], nextId: 1 });
    expect(parseCatalog(undefined)).toEqual({ files: [], nextId: 1 });
    expect(parseCatalog('not json')).toEqual({ files: [], nextId: 1 });
    expect(parseCatalog('{"files": 42}')).toEqual({ files: [], nextId: 1 });
  });

  it('pushes nextId past the largest existing id', () => {
    const parsed = parseCatalog(JSON.stringify({
      files: [{ id: 9, name: 'a.pdf', size: 1, available: true }],
      nextId: 3,
    }));
    expect(parsed.nextId).toBe(10);
    expect(parsed.files).toHaveLength(1);
  });

  it('drops malformed and duplicate-id entries', () => {
    const parsed = parseCatalog(JSON.stringify({
      files: [
        { id: 1, name: 'a.pdf' },
        { id: 1, name: 'dup.pdf' },
        { id: 'x', name: 'bad.pdf' },
        { name: 'no id.pdf' },
        null,
      ],
      nextId: 50,
    }));
    expect(parsed.files.map((f) => f.name)).toEqual(['a.pdf']);
    expect(parsed.nextId).toBe(50);
  });

  it('backfills originalName from the stored name for older records', () => {
    const parsed = parseCatalog(JSON.stringify({
      files: [
        { id: 5, name: 'نام نمایشی.pdf', storedName: '5-جزوه ریاضی (۱).pdf' },
        { id: 6, name: 'نام.pdf', storedName: '6-file' },
        { id: 7, name: 'ساده.pdf' },
      ],
      nextId: 8,
    }));
    expect(parsed.files[0]?.originalName).toBe('جزوه ریاضی (۱).pdf');
    expect(parsed.files[1]?.originalName).toBe('نام.pdf');
    expect(parsed.files[2]?.originalName).toBe('ساده.pdf');
  });

  it('coerces kinds through the canonical kind list and keeps the trash marker', () => {
    const parsed = parseCatalog(JSON.stringify({
      files: [
        { id: 1, name: 'a.pdf', kind: 'نمونه سوال', deletedAt: '2026-10-01T00:00:00.000Z' },
        { id: 2, name: 'b.pdf', kind: 'نامعتبر' },
      ],
      nextId: 3,
    }));
    expect(parsed.files[0]?.kind).toBe('نمونه\u200Cسوال');
    expect(parsed.files[0]?.deletedAt).toBe('2026-10-01T00:00:00.000Z');
    expect(parsed.files[1]?.kind).toBeNull();
  });
});
