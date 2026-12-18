import { describe, expect, it } from 'vitest';
import { pruneTrashSelection, trashedFileIds } from './trashSelection';

const files = [
  { id: 1, deletedAt: '2026-01-01T00:00:00.000Z' },
  { id: 2, deletedAt: '2026-01-02T00:00:00.000Z' },
  { id: 3, deletedAt: null },
];

describe('pruneTrashSelection', () => {
  it('keeps only files that are still in the trash', () => {
    expect(pruneTrashSelection(files, [1, 3, 99], 2)).toEqual({
      selectedIds: [1],
      confirmId: 2,
    });
  });

  it('drops a stale confirmation for a restored or erased file', () => {
    expect(pruneTrashSelection(files, [], 3).confirmId).toBeNull();
    expect(pruneTrashSelection(files, [], 99).confirmId).toBeNull();
    expect(pruneTrashSelection(files, [], null).confirmId).toBeNull();
  });

  it('dedupes the selection', () => {
    expect(pruneTrashSelection(files, [1, 1, 2], null).selectedIds).toEqual([1, 2]);
  });
});

describe('trashedFileIds', () => {
  it('filters bulk targets to trashed files only', () => {
    expect(trashedFileIds(files, [3, 1, 99, 2])).toEqual([1, 2]);
  });
});
