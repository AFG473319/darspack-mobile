import { describe, expect, it } from 'vitest';

import type { LibraryFile } from '../core/types';
import {
  applyMetaFillLocal,
  fillIsEmpty,
  planSync,
  type RemoteFile,
  type RemoteManifest,
} from './syncPlan';

const sha = (ch: string): string => ch.repeat(64);
const SHA_A = sha('a');
const SHA_B = sha('b');
const SHA_C = sha('c');
const SHA_D = sha('d');
const SHA_E = sha('e');
const SHA_F = sha('f');

function localFile(overrides: Partial<LibraryFile> & { id: number }): LibraryFile {
  return {
    name: `فایل ${overrides.id}.pdf`,
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 100,
    available: true,
    ...overrides,
  };
}

function remoteFile(overrides: Partial<RemoteFile> & { sha256: string }): RemoteFile {
  return {
    id: 1,
    name: 'فایل روی رایانه.pdf',
    size: 100,
    available: true,
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    schoolYear: null,
    note: '',
    tags: [],
    importedAt: null,
    ...overrides,
  };
}

function manifest(files: RemoteFile[], trashed: RemoteManifest['trashed'] = []): RemoteManifest {
  return { files, trashed };
}

describe('planSync transfers', () => {
  it('offers both-direction candidates by hash', () => {
    const plan = planSync(
      [localFile({ id: 1, hash: SHA_A, name: 'روی گوشی.pdf' })],
      manifest([remoteFile({ sha256: SHA_B, id: 7, name: 'روی رایانه.pdf', size: 2048 })]),
    );
    expect(plan.downloads).toHaveLength(1);
    expect(plan.downloads[0]).toMatchObject({
      sha256: SHA_B,
      remoteId: 7,
      name: 'روی رایانه.pdf',
      size: 2048,
    });
    expect(plan.uploads).toHaveLength(1);
    expect(plan.uploads[0]).toMatchObject({ sha256: SHA_A, localId: 1, name: 'روی گوشی.pdf' });
    expect(plan.downloadBytes).toBe(2048);
    expect(plan.uploadBytes).toBe(100);
    expect(plan.metadata).toEqual([]);
  });

  it('suppresses re-download of a hash trashed on the phone', () => {
    const plan = planSync(
      [localFile({ id: 1, hash: SHA_A, deletedAt: '2026-10-01T00:00:00.000Z' })],
      manifest([remoteFile({ sha256: SHA_A })]),
    );
    expect(plan.downloads).toEqual([]);
    expect(plan.uploads).toEqual([]);
  });

  it('suppresses upload of a hash trashed on the desktop', () => {
    const plan = planSync(
      [localFile({ id: 1, hash: SHA_A })],
      manifest([], [{ sha256: SHA_A, name: 'حذف‌شده.pdf', size: 5, deletedAt: '' }]),
    );
    expect(plan.uploads).toEqual([]);
    expect(plan.downloads).toEqual([]);
  });

  it('skips unavailable desktop files and hashless or missing local files', () => {
    const plan = planSync(
      [
        localFile({ id: 1, name: 'بدون شناسه.pdf' }),
        localFile({ id: 2, hash: SHA_B, name: 'کپی گمشده.pdf', available: false }),
        localFile({ id: 3, hash: SHA_C, name: 'سالم.pdf' }),
      ],
      manifest([
        remoteFile({ sha256: SHA_D, name: 'در دسترس نیست.pdf', available: false }),
        remoteFile({ sha256: SHA_E, name: 'قابل دریافت.pdf' }),
      ]),
    );
    expect(plan.downloads.map((d) => d.sha256)).toEqual([SHA_E]);
    expect(plan.uploads.map((u) => u.sha256)).toEqual([SHA_C]);
    expect(plan.skipped).toEqual(
      expect.arrayContaining([
        { sha256: null, name: 'بدون شناسه.pdf', side: 'local', reason: 'no-hash' },
        { sha256: SHA_B, name: 'کپی گمشده.pdf', side: 'local', reason: 'missing-file' },
        { sha256: SHA_D, name: 'در دسترس نیست.pdf', side: 'remote', reason: 'unavailable' },
      ]),
    );
    expect(plan.skipped).toHaveLength(3);
  });

  it('reports same content under different names without merging names', () => {
    const plan = planSync(
      [localFile({ id: 1, hash: SHA_A, name: 'نام گوشی.pdf', originalName: 'نام گوشی.pdf' })],
      manifest([remoteFile({ sha256: SHA_A, name: 'نام رایانه.pdf' })]),
    );
    expect(plan.downloads).toEqual([]);
    expect(plan.uploads).toEqual([]);
    expect(plan.sameContentDifferentName).toEqual([
      { sha256: SHA_A, localName: 'نام گوشی.pdf', remoteName: 'نام رایانه.pdf' },
    ]);
  });

  it('names an upload candidate by its original name, not the display rename', () => {
    const plan = planSync(
      [
        localFile({
          id: 1,
          hash: SHA_A,
          name: 'نام نمایشی.pdf',
          originalName: 'جزوه.اصلی (۱).pdf',
          storedName: '1-جزوه.اصلی (۱).pdf',
        }),
      ],
      manifest([]),
    );
    expect(plan.uploads).toHaveLength(1);
    expect(plan.uploads[0]?.name).toBe('جزوه.اصلی (۱).pdf');
  });

  it('puts same-name different-content files in their own direction lists', () => {
    const plan = planSync(
      [localFile({ id: 1, hash: SHA_A, name: 'جزوه.pdf', originalName: 'جزوه.pdf' })],
      manifest([remoteFile({ sha256: SHA_B, name: 'جزوه.pdf' })]),
    );
    expect(plan.downloads.map((d) => d.sha256)).toEqual([SHA_B]);
    expect(plan.uploads.map((u) => u.sha256)).toEqual([SHA_A]);
  });

  it('collapses duplicate local rows sharing one hash into one upload', () => {
    const plan = planSync(
      [
        localFile({ id: 1, hash: SHA_A, name: 'کپی یک.pdf' }),
        localFile({ id: 2, hash: SHA_A, name: 'کپی دو.pdf', subject: 'ریاضی' }),
      ],
      manifest([]),
    );
    expect(plan.uploads).toHaveLength(1);
    // The most completely classified row represents the hash.
    expect(plan.uploads[0]?.localId).toBe(2);
  });
});

describe('planSync metadata', () => {
  it('fills blanks in both directions and unions tags', () => {
    const plan = planSync(
      [
        localFile({
          id: 1,
          hash: SHA_A,
          name: 'مشترک.pdf',
          chapter: 2,
          tags: ['تابع'],
          note: 'یادداشت گوشی',
        }),
      ],
      manifest([
        remoteFile({
          sha256: SHA_A,
          name: 'مشترک.pdf',
          subject: 'ریاضی',
          kind: 'جزوه',
          tags: ['تابع', 'امتحان'],
        }),
      ]),
    );
    expect(plan.metadata).toHaveLength(1);
    const entry = plan.metadata[0];
    expect(entry?.toLocal).toEqual({
      subject: 'ریاضی',
      kind: 'جزوه',
      addTags: ['امتحان'],
    });
    expect(entry?.toRemote).toEqual({ chapter: 2, note: 'یادداشت گوشی', addTags: [] });
    expect(entry?.conflicts).toEqual([]);
    expect(plan.metaToLocalCount).toBe(1);
    expect(plan.metaToRemoteCount).toBe(1);
    expect(entry?.remotePayload).toMatchObject({
      sha256: SHA_A,
      chapter: 2,
      note: 'یادداشت گوشی',
      tags: ['تابع'],
    });
  });

  it('reports different non-blank values as conflicts and keeps both sides', () => {
    const plan = planSync(
      [localFile({ id: 1, hash: SHA_A, subject: 'ریاضی', chapter: 2 })],
      manifest([
        remoteFile({ sha256: SHA_A, subject: 'علوم', chapter: 3, kind: 'جزوه' }),
      ]),
    );
    expect(plan.metadata).toHaveLength(1);
    expect(plan.metadata[0]?.conflicts).toEqual([
      { field: 'subject', localValue: 'ریاضی', remoteValue: 'علوم' },
      { field: 'chapter', localValue: '2', remoteValue: '3' },
    ]);
    expect(plan.conflicts).toHaveLength(2);
    // The kind only exists on the desktop, so it still fills locally.
    expect(plan.metadata[0]?.toLocal.kind).toBe('جزوه');
    expect(fillIsEmpty(plan.metadata[0]?.toRemote ?? { addTags: [] })).toBe(true);
  });

  it('treats match-key-equal subjects and canonical kinds as the same value', () => {
    const plan = planSync(
      [localFile({ id: 1, hash: SHA_A, subject: 'رياضي', kind: 'نمونه سوال' as never })],
      manifest([
        remoteFile({ sha256: SHA_A, subject: 'ریاضی', kind: 'نمونه\u200Cسوال' }),
      ]),
    );
    // kind stored uncanonicalized locally still resolves equal.
    expect(plan.metadata).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it('produces an empty plan against a post-sync manifest', () => {
    const local = [
      localFile({ id: 1, hash: SHA_A, name: 'الف.pdf', subject: 'ریاضی', tags: ['تابع'] }),
      localFile({ id: 2, hash: SHA_B, name: 'ب.pdf' }),
    ];
    const remote = manifest([
      remoteFile({ sha256: SHA_A, name: 'الف.pdf', chapter: 4, tags: ['امتحان'] }),
      remoteFile({ sha256: SHA_C, id: 9, name: 'ج.pdf', subject: 'علوم', size: 300 }),
    ]);

    const first = planSync(local, remote);
    expect(first.downloads).toHaveLength(1);
    expect(first.uploads).toHaveLength(1);
    expect(first.metaToLocalCount).toBe(1);
    expect(first.metaToRemoteCount).toBe(1);

    // Simulate the completed sync: download ج locally with sender
    // metadata, upload ب to the desktop, and apply both metadata fills.
    const afterLocal = local.map((file) =>
      file.hash === SHA_A
        ? applyMetaFillLocal(file, first.metadata[0]?.toLocal ?? { addTags: [] })
        : file,
    );
    afterLocal.push(
      localFile({
        id: 3,
        hash: SHA_C,
        name: 'ج.pdf',
        originalName: 'ج.pdf',
        subject: 'علوم',
        size: 300,
      }),
    );
    const afterRemote = manifest([
      remoteFile({
        sha256: SHA_A,
        name: 'الف.pdf',
        chapter: 4,
        subject: 'ریاضی',
        tags: ['امتحان', 'تابع'],
      }),
      remoteFile({ sha256: SHA_C, id: 9, name: 'ج.pdf', subject: 'علوم', size: 300 }),
      remoteFile({ sha256: SHA_B, id: 10, name: 'ب.pdf' }),
    ]);

    const second = planSync(afterLocal, afterRemote);
    expect(second.downloads).toEqual([]);
    expect(second.uploads).toEqual([]);
    expect(second.metadata).toEqual([]);
    expect(second.downloadBytes).toBe(0);
    expect(second.uploadBytes).toBe(0);
    expect(second.metaToLocalCount).toBe(0);
    expect(second.metaToRemoteCount).toBe(0);
  });

  it('unions metadata across local rows sharing one hash before merging', () => {
    const plan = planSync(
      [
        localFile({
          id: 1,
          hash: SHA_A,
          name: 'کپی یک.pdf',
          subject: 'ریاضی',
        }),
        localFile({
          id: 2,
          hash: SHA_A,
          name: 'کپی دو.pdf',
          chapter: 3,
          tags: ['تابع'],
        }),
      ],
      manifest([remoteFile({ sha256: SHA_A, name: 'کپی دو.pdf' })]),
    );
    expect(plan.metadata).toHaveLength(1);
    const entry = plan.metadata[0];
    // The representative (most completely classified row) lends its name.
    expect(entry?.name).toBe('کپی دو.pdf');
    expect(entry?.remotePayload).toMatchObject({
      sha256: SHA_A,
      subject: 'ریاضی',
      chapter: 3,
      tags: ['تابع'],
    });
    expect(entry?.toRemote).toEqual({
      subject: 'ریاضی',
      chapter: 3,
      addTags: ['تابع'],
    });
    expect(entry?.toLocal).toEqual({ addTags: [] });
    expect(entry?.conflicts).toEqual([]);
  });

  it('unions tags from every local row sharing one hash', () => {
    const plan = planSync(
      [
        localFile({ id: 1, hash: SHA_A, name: 'اول.pdf', tags: ['امتحان'] }),
        localFile({ id: 2, hash: SHA_A, name: 'دوم.pdf', tags: ['تابع', 'امتحان'] }),
      ],
      manifest([remoteFile({ sha256: SHA_A, name: 'اول.pdf' })]),
    );
    expect(plan.metadata).toHaveLength(1);
    expect(plan.metadata[0]?.remotePayload.tags).toEqual(['امتحان', 'تابع']);
    expect(plan.metadata[0]?.toRemote.addTags).toEqual(['امتحان', 'تابع']);
  });

  it('keeps a metadata-only conflict entry when no fill is possible', () => {
    const plan = planSync(
      [localFile({ id: 1, hash: SHA_F, subject: 'ریاضی' })],
      manifest([remoteFile({ sha256: SHA_F, subject: 'علوم' })]),
    );
    expect(plan.metadata).toHaveLength(1);
    expect(plan.metaToLocalCount).toBe(0);
    expect(plan.metaToRemoteCount).toBe(0);
  });
});

describe('planSync at scale', () => {
  it('plans a large catalog/manifest with exact counts', () => {
    const shaAt = (n: number): string => n.toString(16).padStart(64, '0');
    const total = 1500;
    const local: LibraryFile[] = [];
    const remoteFiles: RemoteFile[] = [];
    // Hashes 1..750 exist on both sides with one fillable field each
    // direction (local chapter-only vs remote subject-only).
    for (let i = 1; i <= 750; i += 1) {
      local.push(localFile({ id: i, hash: shaAt(i), name: `shared-${i}.pdf`, chapter: 2 }));
      remoteFiles.push(remoteFile({ sha256: shaAt(i), name: `shared-${i}.pdf`, subject: 'ریاضی' }));
    }
    // Hashes 751..1125 local-only (uploads), 1126..1500 remote-only (downloads).
    for (let i = 751; i <= 1125; i += 1) {
      local.push(localFile({ id: i, hash: shaAt(i), name: `local-${i}.pdf` }));
    }
    for (let i = 1126; i <= total; i += 1) {
      remoteFiles.push(remoteFile({ sha256: shaAt(i), id: i, name: `remote-${i}.pdf`, size: 10 }));
    }

    const plan = planSync(local, manifest(remoteFiles));
    expect(plan.downloads).toHaveLength(375);
    expect(plan.uploads).toHaveLength(375);
    expect(plan.metadata).toHaveLength(750);
    expect(plan.metaToLocalCount).toBe(750);
    expect(plan.metaToRemoteCount).toBe(750);
    expect(plan.downloadBytes).toBe(375 * 10);
    expect(plan.uploadBytes).toBe(375 * 100);
    expect(plan.skipped).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });
});

describe('applyMetaFillLocal', () => {
  it('fills blanks, unions tags, and never overwrites a set value', () => {
    const file = localFile({
      id: 1,
      subject: 'ریاضی',
      chapter: null,
      tags: ['تابع'],
    });
    const filled = applyMetaFillLocal(file, {
      subject: 'علوم',
      chapter: 5,
      addTags: ['تابع', 'امتحان'],
    });
    expect(filled.subject).toBe('ریاضی');
    expect(filled.chapter).toBe(5);
    expect(filled.tags).toEqual(['تابع', 'امتحان']);
  });

  it('returns the same record when the fill changes nothing', () => {
    const file = localFile({ id: 1, subject: 'ریاضی' });
    expect(applyMetaFillLocal(file, { subject: 'علوم', addTags: [] })).toBe(file);
  });
});

describe('planSync ordering and duplicate groups', () => {
  it('keeps manifest order between names whose match keys tie', () => {
    const plan = planSync(
      [],
      manifest([
        remoteFile({ sha256: SHA_A, id: 1, name: 'B.pdf' }),
        remoteFile({ sha256: SHA_B, id: 2, name: 'a.pdf' }),
        remoteFile({ sha256: SHA_C, id: 3, name: 'A.pdf' }),
      ]),
    );
    expect(plan.downloads.map((d) => d.name)).toEqual(['a.pdf', 'A.pdf', 'B.pdf']);
  });

  it('unions metadata across many rows sharing one hash, first value by id', () => {
    const plan = planSync(
      [
        localFile({ id: 3, hash: SHA_A, name: 'سوم.pdf', chapter: 3, tags: ['c'] }),
        localFile({ id: 1, hash: SHA_A, name: 'اول.pdf', subject: 'ریاضی', tags: ['a'] }),
        localFile({ id: 2, hash: SHA_A, name: 'دوم.pdf', lesson: 2, note: 'یادداشت', tags: ['a', 'b'] }),
      ],
      manifest([remoteFile({ sha256: SHA_A, name: 'دوم.pdf' })]),
    );
    expect(plan.metadata).toHaveLength(1);
    const entry = plan.metadata[0];
    // Row 2 is the most completely classified, so it lends the name;
    // scalars the representative lacks come from the lowest-id row
    // that has them, and tags union in id order.
    expect(entry?.name).toBe('دوم.pdf');
    expect(entry?.remotePayload).toMatchObject({
      sha256: SHA_A,
      subject: 'ریاضی',
      chapter: 3,
      lesson: 2,
      note: 'یادداشت',
    });
    expect(entry?.remotePayload.tags).toEqual(['a', 'b', 'c']);
  });

  it('still reports a hash missing-file when every copy is unavailable', () => {
    const plan = planSync(
      [
        localFile({ id: 1, hash: SHA_A, name: 'الف.pdf', available: false }),
        localFile({ id: 2, hash: SHA_A, name: 'ب.pdf', available: false, subject: 'ریاضی' }),
      ],
      manifest([]),
    );
    expect(plan.uploads).toEqual([]);
    expect(plan.skipped).toEqual([
      { sha256: SHA_A, name: 'ب.pdf', side: 'local', reason: 'missing-file' },
    ]);
  });
});
