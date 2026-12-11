import { describe, expect, it } from 'vitest';

import { flagFileIssues } from './dedupe';
import type { LibraryFile } from './types';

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

describe('flagFileIssues', () => {
  it('R1: same hash flags every copy as a duplicate', () => {
    const files = [
      file({ id: 1, name: 'a.pdf', hash: 'aa01' }),
      file({ id: 2, name: 'b.pdf', hash: 'aa01' }),
      file({ id: 3, name: 'c.pdf', hash: 'bb02' }),
    ];
    const issues = flagFileIssues(files);
    expect(issues.get(1)).toEqual({ kind: 'duplicate', otherIds: [2], otherNames: ['b.pdf'] });
    expect(issues.get(2)?.kind).toBe('duplicate');
    expect(issues.has(3)).toBe(false);
  });

  it('R2: same normalized name with different hashes is a conflict', () => {
    const files = [
      file({ id: 1, name: 'جزوه ریاضی.pdf', hash: 'aa01' }),
      file({ id: 2, name: 'جزوه ریاضی.pdf', hash: 'bb02' }),
    ];
    const issues = flagFileIssues(files);
    expect(issues.get(1)?.kind).toBe('conflict');
    expect(issues.get(2)?.kind).toBe('conflict');
  });

  it('name matching goes through Persian normalization (Arabic ي)', () => {
    const files = [
      file({ id: 1, name: 'رياضي.pdf', hash: 'aa01' }),
      file({ id: 2, name: 'ریاضی.pdf', hash: 'bb02' }),
    ];
    expect(flagFileIssues(files).get(1)?.kind).toBe('conflict');
  });

  it('same name and same hash stays a duplicate, not a conflict', () => {
    const files = [
      file({ id: 1, name: 'a.pdf', hash: 'aa01' }),
      file({ id: 2, name: 'a.pdf', hash: 'aa01' }),
    ];
    expect(flagFileIssues(files).get(1)?.kind).toBe('duplicate');
  });

  it('files without a hash are never flagged by size or name alone', () => {
    const files = [
      file({ id: 1, name: 'a.pdf' }),
      file({ id: 2, name: 'a.pdf' }),
      file({ id: 3, name: 'a.pdf', hash: 'aa01' }),
    ];
    const issues = flagFileIssues(files);
    expect(issues.has(1)).toBe(false);
    expect(issues.has(2)).toBe(false);
  });

  it('a single distinct hash among same-name files is not a conflict', () => {
    const files = [
      file({ id: 1, name: 'a.pdf', hash: 'aa01' }),
      file({ id: 2, name: 'a.pdf', hash: 'aa01' }),
      file({ id: 3, name: 'a.pdf' }),
    ];
    const issues = flagFileIssues(files);
    expect(issues.get(1)?.kind).toBe('duplicate');
    expect(issues.has(3)).toBe(false);
  });

  it('R2 keys on the immutable original name, not the display name', () => {
    const files = [
      file({ id: 1, name: 'نامی دیگر.pdf', originalName: 'جزوه.pdf', hash: 'aa01' }),
      file({ id: 2, name: 'جزوه.pdf', originalName: 'جزوه.pdf', hash: 'bb02' }),
    ];
    expect(flagFileIssues(files).get(1)?.kind).toBe('conflict');
  });

  it('an empty library flags nothing', () => {
    expect(flagFileIssues([]).size).toBe(0);
  });
});
