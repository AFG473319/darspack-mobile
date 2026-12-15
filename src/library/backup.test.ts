import { describe, expect, it } from 'vitest';
import { strToU8 } from 'fflate';

import type { Catalog } from './catalog';
import type { LibraryFile } from '../core/types';
import {
  MAX_BACKUP_BYTES,
  MAX_BACKUP_ENTRY_BYTES,
  MAX_BACKUP_TOTAL_BYTES,
  assertBackupEntriesWithinBudget,
  buildBackupZip,
  parseBackupZip,
} from './backup';
import { findZipEocd } from './contentText';

function record(id: number, overrides: Partial<LibraryFile> = {}): LibraryFile {
  return {
    id,
    name: `file-${id}.txt`,
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 0,
    available: true,
    storedName: `${id}-file-${id}.txt`,
    ...overrides,
  };
}

describe('backup size budgets', () => {
  it('declares the three caps', () => {
    expect(MAX_BACKUP_BYTES).toBe(512 * 1024 * 1024);
    expect(MAX_BACKUP_ENTRY_BYTES).toBe(512 * 1024 * 1024);
    expect(MAX_BACKUP_TOTAL_BYTES).toBe(1024 * 1024 * 1024);
  });

  it('accepts entries within the caps', () => {
    expect(() => assertBackupEntriesWithinBudget([])).not.toThrow();
    expect(() =>
      assertBackupEntriesWithinBudget([{ uncompressedSize: MAX_BACKUP_ENTRY_BYTES }]),
    ).not.toThrow();
    expect(() =>
      assertBackupEntriesWithinBudget([
        { uncompressedSize: 400 * 1024 * 1024 },
        { uncompressedSize: 400 * 1024 * 1024 },
      ]),
    ).not.toThrow();
  });

  it('rejects a single oversized entry', () => {
    expect(() =>
      assertBackupEntriesWithinBudget([{ uncompressedSize: MAX_BACKUP_ENTRY_BYTES + 1 }]),
    ).toThrow();
  });

  it('rejects a summed size over the total cap', () => {
    expect(() =>
      assertBackupEntriesWithinBudget([
        { uncompressedSize: 400 * 1024 * 1024 },
        { uncompressedSize: 400 * 1024 * 1024 },
        { uncompressedSize: 400 * 1024 * 1024 },
      ]),
    ).toThrow();
  });
});

describe('buildBackupZip / parseBackupZip', () => {
  it('round-trips a small backup with a missing file accounted', async () => {
    const catalog: Catalog = {
      nextId: 4,
      files: [
        record(1, { name: 'جزوه.pdf', storedName: '1-notes.pdf' }),
        record(2, { name: 'gone.txt', storedName: '2-gone.txt', deletedAt: '2026-01-01T00:00:00.000Z' }),
        record(3, { name: 'missing.txt', storedName: '3-missing.txt' }),
      ],
    };
    const bytesById = new Map<number, Uint8Array>([
      [1, strToU8('pdf-bytes')],
      [2, strToU8('trash-bytes')],
    ]);
    const built = await buildBackupZip(catalog, async (r) => bytesById.get(r.id) ?? null, {
      tasks: [],
      nextId: 1,
    });
    expect(built.included).toBe(2);
    expect(built.missing).toBe(1);

    const parsed = parseBackupZip(built.bytes);
    expect(parsed.catalog.files.map((f) => f.id)).toEqual([1, 2, 3]);
    expect(parsed.files.get('1-notes.pdf')).toEqual(strToU8('pdf-bytes'));
    expect(parsed.files.get('2-gone.txt')).toEqual(strToU8('trash-bytes'));
    expect(parsed.files.has('3-missing.txt')).toBe(false);
    expect(parsed.missing).toBe(1);
    expect(parsed.tasks).toEqual({ tasks: [], nextId: 1 });
  });

  it('rejects non-zip input', () => {
    expect(() => parseBackupZip(strToU8('this is not a zip archive at all'))).toThrow();
  });

  it('rejects a zip whose central directory claims an oversized entry', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1)] };
    const built = await buildBackupZip(catalog, async () => strToU8('data'));
    const patched = new Uint8Array(built.bytes);
    const eocd = findZipEocd(patched, 0);
    expect(eocd).not.toBeNull();
    if (!eocd) return;
    // First central-directory header: uncompressed size at offset 24.
    const view = new DataView(patched.buffer, patched.byteOffset, patched.byteLength);
    view.setUint32(eocd.cdOffset + 24, MAX_BACKUP_ENTRY_BYTES + 1, true);
    expect(() => parseBackupZip(patched)).toThrow();
  });
});
