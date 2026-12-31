import { describe, expect, it } from 'vitest';

import {
  nextIdFloor,
  normalizeCatalog,
  parseCatalog,
  parseCatalogDetailed,
  reserveCatalogIds,
  serializeCatalog,
  withNextIdAtLeast,
  type Catalog,
} from './catalog';
import type { LibraryFile } from '../core/types';

function catalogFile(id: number, name = `f${id}.pdf`): LibraryFile {
  return {
    id,
    name,
    originalName: name,
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 1,
    available: true,
  };
}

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

  it('flags corrupt text separately from a missing store', () => {
    const empty = { files: [], nextId: 1 };
    expect(parseCatalogDetailed(null)).toEqual({ catalog: empty, corrupt: false, repaired: false });
    expect(parseCatalogDetailed(undefined)).toEqual({ catalog: empty, corrupt: false, repaired: false });
    expect(parseCatalogDetailed('')).toEqual({ catalog: empty, corrupt: false, repaired: false });
    expect(parseCatalogDetailed('not json')).toEqual({ catalog: empty, corrupt: true, repaired: false });
    expect(parseCatalogDetailed('{"files": 42}')).toEqual({ catalog: empty, corrupt: true, repaired: false });
    expect(parseCatalogDetailed('[]')).toEqual({ catalog: empty, corrupt: true, repaired: false });
    expect(parseCatalogDetailed('{"files": [], "nextId": 1}')).toEqual({
      catalog: empty,
      corrupt: false,
      repaired: false,
    });
  });

  it('drops stored names that are not single file names', () => {
    const backslash = String.fromCharCode(92);
    const control = String.fromCharCode(1);
    const parsed = parseCatalog(JSON.stringify({
      files: [
        { id: 1, name: 'a.pdf', storedName: '../evil.pdf' },
        { id: 2, name: 'b.pdf', storedName: 'nested/b.pdf' },
        { id: 3, name: 'c.pdf', storedName: `nested${backslash}c.pdf` },
        { id: 4, name: 'd.pdf', storedName: '..' },
        { id: 5, name: 'e.pdf', storedName: '.' },
        { id: 6, name: 'f.pdf', storedName: `bad${control}name.pdf` },
        { id: 7, name: 'g.pdf', storedName: '7-good.pdf' },
      ],
      nextId: 8,
    }));
    expect(parsed.files).toHaveLength(7);
    expect(parsed.files.map((f) => f.storedName)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      '7-good.pdf',
    ]);
    // A dropped stored name must not leak into the recovered original name.
    expect(parsed.files[0]?.originalName).toBe('a.pdf');
  });

  it('regenerates a unique stored name for later duplicates', () => {
    const parsed = parseCatalog(JSON.stringify({
      files: [
        { id: 1, name: 'a.pdf', originalName: 'a.pdf', storedName: 'dup.pdf' },
        { id: 2, name: 'b.pdf', originalName: 'b.pdf', storedName: 'dup.pdf' },
        { id: 3, name: 'c.pdf', originalName: 'a:b.pdf', storedName: 'dup.pdf' },
      ],
      nextId: 4,
    }));
    expect(parsed.files.map((f) => f.storedName)).toEqual(['dup.pdf', '2-b.pdf', '3-a-b.pdf']);
    // Regenerated names do not exist on disk, so those records must
    // not claim availability (reconciliation confirms the rest).
    expect(parsed.files.map((f) => f.available)).toEqual([true, false, false]);
    expect(parseCatalogDetailed(JSON.stringify({
      files: [
        { id: 1, name: 'a.pdf', originalName: 'a.pdf', storedName: 'dup.pdf' },
        { id: 2, name: 'b.pdf', originalName: 'b.pdf', storedName: 'dup.pdf' },
      ],
      nextId: 3,
    })).repaired).toBe(true);
  });

  it('keeps a duplicate-id record with a different stored copy under a fresh id', () => {
    const detailed = parseCatalogDetailed(JSON.stringify({
      files: [
        { id: 1, name: 'a.pdf', originalName: 'a.pdf', storedName: '1-a.pdf' },
        { id: 1, name: 'b.pdf', originalName: 'b.pdf', storedName: '1-b.pdf' },
        { id: 2, name: 'c.pdf', originalName: 'c.pdf', storedName: '2-c.pdf' },
        // Same id claiming the same stored copy as the kept record:
        // a repeated claim, dropped without losing a file.
        { id: 1, name: 'a-again.pdf', originalName: 'a-again.pdf', storedName: '1-a.pdf' },
      ],
      nextId: 3,
    }));
    expect(detailed.corrupt).toBe(false);
    expect(detailed.repaired).toBe(true);
    expect(detailed.catalog.files.map((f) => [f.id, f.name, f.storedName])).toEqual([
      [1, 'a.pdf', '1-a.pdf'],
      [3, 'b.pdf', '1-b.pdf'],
      [2, 'c.pdf', '2-c.pdf'],
    ]);
    expect(detailed.catalog.nextId).toBe(4);
  });

  it('serializes a normalized catalog: no duplicate ids, counter past live ids', () => {
    const text = serializeCatalog({
      files: [
        { id: 9, name: 'a.pdf', originalName: 'a.pdf', storedName: 'dup.pdf', subject: null, chapter: null, lesson: null, kind: null, size: 1, available: true },
        { id: 9, name: 'dup.pdf', originalName: 'dup.pdf', storedName: 'dup.pdf', subject: null, chapter: null, lesson: null, kind: null, size: 1, available: true },
        { id: 3, name: 'b.pdf', originalName: 'b.pdf', storedName: 'dup.pdf', subject: null, chapter: null, lesson: null, kind: null, size: 1, available: true },
      ],
      nextId: 2,
    });
    const parsed = parseCatalog(text);
    expect(parsed.files.map((f) => f.id)).toEqual([9, 3]);
    expect(parsed.nextId).toBe(10);
    const stored = parsed.files.map((f) => f.storedName);
    expect(new Set(stored).size).toBe(stored.length);
  });

  it('normalizes an in-memory catalog the same way as a loaded one', () => {
    const normalized = normalizeCatalog({
      files: [
        { id: 4, name: 'a.pdf', originalName: 'a.pdf', subject: null, chapter: null, lesson: null, kind: null, size: 1, available: true },
      ],
      nextId: 1,
    });
    expect(normalized.nextId).toBe(5);
    expect(normalized.files).toHaveLength(1);
  });

  it('suffixes a regenerated stored name that is also taken', () => {
    const parsed = parseCatalog(JSON.stringify({
      files: [
        { id: 9, name: 'x.pdf', originalName: 'b.pdf', storedName: '2-b.pdf' },
        { id: 1, name: 'a.pdf', originalName: 'a.pdf', storedName: 'dup.pdf' },
        { id: 2, name: 'b.pdf', originalName: 'b.pdf', storedName: 'dup.pdf' },
      ],
      nextId: 10,
    }));
    expect(parsed.files[2]?.storedName).toBe('2-b.pdf-2');
    const stored = parsed.files.map((f) => f.storedName);
    expect(new Set(stored).size).toBe(stored.length);
  });
});

describe('id allocation helpers', () => {
  it('nextIdFloor is one past the largest id (1 for an empty list)', () => {
    expect(nextIdFloor([])).toBe(1);
    expect(nextIdFloor([catalogFile(3), catalogFile(9), catalogFile(4)])).toBe(10);
  });

  it('withNextIdAtLeast raises the counter and never lowers it', () => {
    const catalog: Catalog = { files: [catalogFile(9)], nextId: 10 };
    expect(withNextIdAtLeast(catalog, 3)).toBe(catalog);
    expect(withNextIdAtLeast(catalog, 25).nextId).toBe(25);
    const stale: Catalog = { files: [catalogFile(2)], nextId: 3 };
    expect(withNextIdAtLeast(stale, 10).nextId).toBe(10);
    const pastLive: Catalog = { files: [catalogFile(7)], nextId: 2 };
    expect(withNextIdAtLeast(pastLive, 1).nextId).toBe(8);
  });

  it('reserveCatalogIds hands out sequential ids and advances the counter', () => {
    const catalog: Catalog = { files: [catalogFile(4)], nextId: 2 };
    const reserved = reserveCatalogIds(catalog, 3);
    expect(reserved.ids).toEqual([5, 6, 7]);
    expect(reserved.catalog.nextId).toBe(8);
    const again = reserveCatalogIds(reserved.catalog, 2);
    expect(again.ids).toEqual([8, 9]);
    expect(again.catalog.nextId).toBe(10);
  });

  it('reserveCatalogIds of zero allocates nothing', () => {
    const catalog: Catalog = { files: [], nextId: 5 };
    const reserved = reserveCatalogIds(catalog, 0);
    expect(reserved.ids).toEqual([]);
    expect(reserved.catalog).toBe(catalog);
  });

  it('reserveCatalogIds rejects counts that are not non-negative integers', () => {
    const catalog: Catalog = { files: [], nextId: 1 };
    expect(() => reserveCatalogIds(catalog, -1)).toThrow(RangeError);
    expect(() => reserveCatalogIds(catalog, 1.5)).toThrow(RangeError);
    expect(() => reserveCatalogIds(catalog, Number.NaN)).toThrow(RangeError);
    expect(() => reserveCatalogIds(catalog, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('normalizeCatalog honors a floor above the stored counter', () => {
    const normalized = normalizeCatalog({ files: [catalogFile(1)], nextId: 2 }, 40);
    expect(normalized.nextId).toBe(40);
  });

  it('normalizeCatalog preserves canonical record identity', () => {
    const parsed = parseCatalogDetailed(
      JSON.stringify({ files: [catalogFile(1), catalogFile(2)], nextId: 3 }),
    );
    const normalized = normalizeCatalog(parsed.catalog);
    expect(normalized.files[0]).toBe(parsed.catalog.files[0]);
    expect(normalized.files[1]).toBe(parsed.catalog.files[1]);
  });

  it('normalizeCatalog still coerces non-canonical records', () => {
    const raw = {
      ...catalogFile(1),
      hash: 'ABCDEF',
      originalName: 'folder/report.pdf',
    };
    const normalized = normalizeCatalog({ files: [raw], nextId: 2 });
    expect(normalized.files[0]?.hash).toBe('abcdef');
    expect(normalized.files[0]?.originalName).toBe('report.pdf');
  });

  it('normalizeCatalog repairs duplicate stored names without mutating input records', () => {
    const first = { ...catalogFile(1), storedName: 'a.pdf' };
    const second = catalogFile(2);
    const duplicate = { ...second, storedName: first.storedName };
    const normalized = normalizeCatalog({ files: [first, duplicate], nextId: 3 });
    expect(duplicate.storedName).toBe(first.storedName);
    expect(normalized.files[1]?.storedName).not.toBe(first.storedName);
    expect(normalized.files[1]?.available).toBe(false);
  });

  it('ignores prototype-polluting unknown fields when parsing a catalog', () => {
    const file = JSON.parse(JSON.stringify(catalogFile(1))) as Record<string, unknown>;
    Object.defineProperty(file, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    const raw = JSON.stringify({ files: [file], nextId: 2 });
    expect(raw).toContain('"__proto__"');
    const parsed = parseCatalogDetailed(raw);
    expect(parsed.catalog.files).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
