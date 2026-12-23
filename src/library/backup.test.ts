import { describe, expect, it, vi } from 'vitest';
import { strFromU8, strToU8, zipSync } from 'fflate';

import { serializeCatalog, type Catalog } from './catalog';
import type { LibraryFile } from '../core/types';
import {
  BACKUP_CANCELLED,
  BACKUP_FORMAT,
  MAX_BACKUP_BYTES,
  MAX_BACKUP_CENTRAL_BYTES,
  MAX_BACKUP_ENTRIES,
  MAX_BACKUP_ENTRY_BYTES,
  MAX_BACKUP_METADATA_BYTES,
  MAX_BACKUP_TOTAL_BYTES,
  assertBackupEntriesWithinBudget,
  buildBackupZip,
  byteChunkSource,
  crc32,
  memoryBackupRangeReader,
  openBackup,
  parseBackupZip,
  writeBackupZip,
  type BackupCancelToken,
  type BackupChunkSink,
  type BackupEntrySource,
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
    expect(MAX_BACKUP_METADATA_BYTES).toBe(32 * 1024 * 1024);
    expect(MAX_BACKUP_CENTRAL_BYTES).toBe(16 * 1024 * 1024);
    expect(MAX_BACKUP_ENTRIES).toBe(0xfffe);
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

  it('parses a deflated backup produced by a plain zip writer', () => {
    const catalog: Catalog = { nextId: 2, files: [record(1, { storedName: '1-a.txt' })] };
    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({ format: BACKUP_FORMAT, version: 1, createdAt: '', files: [] }),
      ),
      'catalog.json': strToU8(serializeCatalog(catalog)),
      'files/1-a.txt': strToU8('hello hello hello'),
    });
    const parsed = parseBackupZip(zip);
    expect(parsed.files.get('1-a.txt')).toEqual(strToU8('hello hello hello'));
    expect(parsed.missing).toBe(0);
    expect(parsed.tasks).toBeNull();
  });
});

// --- streaming writer / reader ---------------------------------------------------

function collectingSink() {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let maxChunk = 0;
  const sink: BackupChunkSink = {
    write(chunk: Uint8Array): void {
      chunks.push(new Uint8Array(chunk));
      total += chunk.length;
      maxChunk = Math.max(maxChunk, chunk.length);
    },
  };
  return {
    sink,
    bytes(): Uint8Array {
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      return out;
    },
    total: () => total,
    maxChunk: () => maxChunk,
    writeCount: () => chunks.length,
  };
}

function countedSource(chunks: Uint8Array[], counter: { opens: number }): BackupEntrySource {
  return {
    size: chunks.reduce((sum, c) => sum + c.length, 0),
    async *open(): AsyncIterable<Uint8Array> {
      counter.opens += 1;
      for (const chunk of chunks) yield chunk;
    },
  };
}

describe('crc32', () => {
  it('matches the standard check values', () => {
    expect(crc32(new Uint8Array(0))).toBe(0);
    expect(crc32(strToU8('123456789'))).toBe(0xcbf43926);
    expect(crc32(strToU8('hello'))).toBe(0x3610a686);
  });
});

describe('byteChunkSource', () => {
  it('yields bounded slices and reports its size', async () => {
    const source = byteChunkSource(strToU8('abcde'), 2);
    expect(source.size).toBe(5);
    const parts: string[] = [];
    for await (const chunk of source.open()) parts.push(strFromU8(chunk));
    expect(parts).toEqual(['ab', 'cd', 'e']);

    const emptyParts: Uint8Array[] = [];
    for await (const chunk of byteChunkSource(new Uint8Array(0)).open()) emptyParts.push(chunk);
    expect(emptyParts).toEqual([]);
  });
});

describe('writeBackupZip', () => {
  it('streams a round-trippable backup without holding entries whole', async () => {
    const catalog: Catalog = {
      nextId: 4,
      files: [
        record(1, { storedName: '1-a.txt' }),
        record(2, { storedName: '2-b.txt', deletedAt: '2026-01-01T00:00:00.000Z' }),
        record(3, { storedName: '3-gone.txt' }),
      ],
    };
    const counter = { opens: 0 };
    const collected = collectingSink();
    const result = await writeBackupZip(
      catalog,
      async (r) => {
        if (r.id === 1) return countedSource([strToU8('aa'), strToU8('bb')], counter);
        if (r.id === 2) return countedSource([strToU8('cc')], counter);
        return null;
      },
      collected.sink,
      { tasks: { tasks: [], nextId: 1 }, chunkBytes: 3 },
    );
    expect(result).toMatchObject({ included: 2, missing: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.archiveBytes).toBe(collected.total());
    // Each file entry is opened twice: a measuring pass, then the
    // emit pass whose streamed CRC must agree with the measured one.
    expect(counter.opens).toBe(4);

    const parsed = parseBackupZip(collected.bytes());
    expect(parsed.files.get('1-a.txt')).toEqual(strToU8('aabb'));
    expect(parsed.files.get('2-b.txt')).toEqual(strToU8('cc'));
    expect(parsed.missing).toBe(1);
    expect(parsed.tasks).toEqual({ tasks: [], nextId: 1 });
  });

  it('skips an entry over the per-entry budget, named, instead of aborting', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1)] };
    const collected = collectingSink();
    const result = await writeBackupZip(
      catalog,
      async () => countedSource([strToU8('ab'), strToU8('cde')], { opens: 0 }),
      collected.sink,
      { maxEntryBytes: 4 },
    );
    expect(result.included).toBe(0);
    expect(result.missing).toBe(1);
    expect(result.skipped).toEqual(['file-1.txt']);
    // The archive still opens; the skipped record counts as missing.
    const parsed = parseBackupZip(collected.bytes());
    expect(parsed.missing).toBe(1);
    expect(parsed.files.size).toBe(0);
  });

  it('enforces the summed budget across entries', async () => {
    const catalog: Catalog = { nextId: 3, files: [record(1), record(2)] };
    const collected = collectingSink();
    await expect(
      writeBackupZip(
        catalog,
        async () => countedSource([strToU8('abc')], { opens: 0 }),
        collected.sink,
        { maxTotalBytes: 5 },
      ),
    ).rejects.toThrow();
  });

  it('stops at the cancel token between chunks', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1)] };
    const token: BackupCancelToken = { cancelled: false };
    const collected = collectingSink();
    const source: BackupEntrySource = {
      async *open(): AsyncIterable<Uint8Array> {
        yield strToU8('ab');
        token.cancelled = true;
        yield strToU8('cd');
      },
    };
    await expect(writeBackupZip(catalog, async () => source, collected.sink, { token })).rejects.toThrow(
      BACKUP_CANCELLED,
    );
  });

  it('skips an entry whose bytes contradict its declared size', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1)] };
    const lying: BackupEntrySource = {
      size: 3,
      async *open(): AsyncIterable<Uint8Array> {
        yield strToU8('ab');
      },
    };
    const first = await writeBackupZip(catalog, async () => lying, collectingSink().sink);
    expect(first.included).toBe(0);
    expect(first.skipped).toEqual(['file-1.txt']);

    const growing: BackupEntrySource = {
      size: 2,
      async *open(): AsyncIterable<Uint8Array> {
        yield strToU8('abcde');
      },
    };
    const second = await writeBackupZip(catalog, async () => growing, collectingSink().sink);
    expect(second.included).toBe(0);
    expect(second.skipped).toEqual(['file-1.txt']);
  });

  it('skips an unreadable entry and still exports the rest', async () => {
    const catalog: Catalog = {
      nextId: 4,
      files: [
        record(1, { storedName: '1-a.txt', name: 'سالن.txt' }),
        record(2, { storedName: '2-b.txt', name: 'خراب.txt' }),
        record(3, { storedName: '3-c.txt', name: 'نیمه‌خوانده.txt' }),
      ],
    };
    const collected = collectingSink();
    const result = await writeBackupZip(
      catalog,
      async (r) => {
        if (r.id === 1) return countedSource([strToU8('ok')], { opens: 0 });
        if (r.id === 2) throw new Error('read failed');
        return {
          async *open(): AsyncIterable<Uint8Array> {
            yield strToU8('part');
            throw new Error('read failed midway');
          },
        };
      },
      collected.sink,
    );
    expect(result.included).toBe(1);
    expect(result.missing).toBe(2);
    expect(result.skipped).toEqual(['خراب.txt', 'نیمه‌خوانده.txt']);
    const parsed = parseBackupZip(collected.bytes());
    expect(parsed.files.get('1-a.txt')).toEqual(strToU8('ok'));
    expect(parsed.missing).toBe(2);
  });

  it('fails preflight on an over-cap metadata entry before writing any bytes', async () => {
    const catalog: Catalog = {
      nextId: 2,
      files: [record(1, { note: 'x'.repeat(5000) })],
    };
    const collected = collectingSink();
    await expect(
      writeBackupZip(catalog, async () => countedSource([strToU8('data')], { opens: 0 }), collected.sink, {
        maxMetadataBytes: 1000,
      }),
    ).rejects.toThrow(/catalog\.json/);
    expect(collected.total()).toBe(0);
  });

  it('fails preflight on central-directory and entry-count overage before writing bytes', async () => {
    const catalog: Catalog = {
      nextId: 3,
      files: [record(1, { storedName: '1-a.txt' }), record(2, { storedName: '2-b.txt' })],
    };
    const read = async () => countedSource([strToU8('data')], { opens: 0 });
    const centralSink = collectingSink();
    await expect(
      writeBackupZip(catalog, read, centralSink.sink, { maxCentralBytes: 10 }),
    ).rejects.toThrow(/central directory/);
    expect(centralSink.total()).toBe(0);

    const countSink = collectingSink();
    // Two files plus manifest and catalog make four entries.
    await expect(writeBackupZip(catalog, read, countSink.sink, { maxEntries: 3 })).rejects.toThrow(
      /entries/,
    );
    expect(countSink.total()).toBe(0);
  });

  it('fails the export when an entry changes between measuring and emitting', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1, { name: 'متغیر.txt' })] };
    let opens = 0;
    const changing: BackupEntrySource = {
      size: 4,
      async *open(): AsyncIterable<Uint8Array> {
        opens += 1;
        yield strToU8(opens === 1 ? 'aaaa' : 'bbbb');
      },
    };
    await expect(
      writeBackupZip(catalog, async () => changing, collectingSink().sink),
    ).rejects.toThrow(/متغیر\.txt/);
  });

  it('fails instead of exceeding the finished-archive budget, overhead included', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1)] };
    const collected = collectingSink();
    // The payload fits easily; headers, descriptor, central
    // directory and the metadata entries around it do not.
    await expect(
      writeBackupZip(
        catalog,
        async () => countedSource([strToU8('data')], { opens: 0 }),
        collected.sink,
        { maxArchiveBytes: 64 },
      ),
    ).rejects.toThrow();
    expect(collected.total()).toBeLessThanOrEqual(64);
  });

  it('writes a crc-free local header and a data descriptor per entry', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1, { storedName: '1-a.txt' })] };
    const built = await buildBackupZip(catalog, async () => strToU8('hello'));
    const view = new DataView(built.bytes.buffer, built.bytes.byteOffset, built.bytes.byteLength);
    // Local header: data-descriptor flag set, CRC/sizes zero by design.
    expect(view.getUint16(6, true) & 0x0008).toBe(0x0008);
    expect(view.getUint32(14, true)).toBe(0);
    expect(view.getUint32(18, true)).toBe(0);
    // Descriptor right after the 5 data bytes at offset 30 + name length.
    const descriptorAt = 30 + 'files/1-a.txt'.length + 5;
    expect(view.getUint32(descriptorAt, true)).toBe(0x08074b50);
    expect(view.getUint32(descriptorAt + 4, true)).toBe(crc32(strToU8('hello')));
    expect(view.getUint32(descriptorAt + 8, true)).toBe(5);
    // And the archive still round-trips through the central directory.
    expect(parseBackupZip(built.bytes).files.get('1-a.txt')).toEqual(strToU8('hello'));
  });
});

describe('openBackup', () => {
  async function builtZip(): Promise<Uint8Array> {
    const catalog: Catalog = {
      nextId: 3,
      files: [record(1, { storedName: '1-a.txt' }), record(2, { storedName: '2-b.txt' })],
    };
    const built = await buildBackupZip(catalog, async (r) =>
      r.id === 1 ? strToU8('same-content-here') : strToU8('other'),
    );
    return built.bytes;
  }

  it('reads metadata and streams one stored entry at a time', async () => {
    const bytes = await builtZip();
    const opened = await openBackup(memoryBackupRangeReader(bytes), { chunkBytes: 3 });
    expect(opened.catalog.files.map((f) => f.id)).toEqual([1, 2]);
    expect(opened.missing).toBe(0);
    expect(opened.tasks).toBeNull();
    expect(opened.manifest.format).toBe(BACKUP_FORMAT);
    expect(opened.entries.map((e) => e.name)).toContain('files/1-a.txt');

    const collected = collectingSink();
    const written = await opened.extractStoredFile('1-a.txt', collected.sink);
    expect(written).toBe('same-content-here'.length);
    expect(strFromU8(collected.bytes())).toBe('same-content-here');
    expect(collected.maxChunk()).toBeLessThanOrEqual(3);
    expect(collected.writeCount()).toBeGreaterThan(1);

    const missing = collectingSink();
    await expect(opened.extractStoredFile('9-nope.txt', missing.sink)).resolves.toBeNull();
    expect(missing.total()).toBe(0);
  });

  it('extracts a deflated entry produced by another writer', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1, { storedName: '1-a.txt' })] };
    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({ format: BACKUP_FORMAT, version: 1, createdAt: '', files: [] }),
      ),
      'catalog.json': strToU8(serializeCatalog(catalog)),
      'files/1-a.txt': strToU8('hello hello hello'),
    });
    const opened = await openBackup(memoryBackupRangeReader(zip), { chunkBytes: 4 });
    const collected = collectingSink();
    await expect(opened.extractStoredFile('1-a.txt', collected.sink)).resolves.toBe(
      'hello hello hello'.length,
    );
    expect(collected.bytes()).toEqual(strToU8('hello hello hello'));
  });

  it('rejects an oversized archive before reading any of it', async () => {
    const read = vi.fn(() => new Uint8Array(0));
    await expect(
      openBackup({ size: MAX_BACKUP_BYTES + 1, read }),
    ).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects oversized entries from the central directory before extraction', async () => {
    const bytes = await builtZip();
    await expect(
      openBackup(memoryBackupRangeReader(bytes), { maxEntryBytes: 4 }),
    ).rejects.toThrow();
  });

  it('caps metadata entries at the metadata budget', async () => {
    const bytes = await builtZip();
    await expect(
      openBackup(memoryBackupRangeReader(bytes), { maxMetadataBytes: 4 }),
    ).rejects.toThrow();
  });

  it('rejects a manifest with the wrong format', async () => {
    const zip = zipSync({
      'manifest.json': strToU8(JSON.stringify({ format: 'something-else', version: 1, files: [] })),
    });
    await expect(openBackup(memoryBackupRangeReader(zip))).rejects.toThrow();
  });

  it('detects a corrupted entry through its CRC-32', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1, { storedName: '1-a.txt' })] };
    const zip = new Uint8Array(
      zipSync(
        {
          'manifest.json': strToU8(
            JSON.stringify({ format: BACKUP_FORMAT, version: 1, createdAt: '', files: [] }),
          ),
          'catalog.json': strToU8(serializeCatalog(catalog)),
          'files/1-a.txt': strToU8('data'),
        },
        { level: 0 },
      ),
    );
    const eocd = findZipEocd(zip, 0);
    expect(eocd).not.toBeNull();
    if (!eocd) return;
    // Locate the central header by its file name; CRC-32 sits 30 bytes
    // before the name (46-byte header, CRC at offset 16).
    const needle = strToU8('files/1-a.txt');
    let nameIndex = -1;
    outer: for (let i = eocd.cdOffset; i + needle.length <= zip.length; i += 1) {
      for (let j = 0; j < needle.length; j += 1) {
        if (zip[i + j] !== needle[j]) continue outer;
      }
      nameIndex = i;
      break;
    }
    expect(nameIndex).toBeGreaterThan(eocd.cdOffset);
    zip[nameIndex - 30] = (zip[nameIndex - 30] ?? 0) ^ 0xff;

    // The central CRC no longer agrees with the local header, so
    // the archive is rejected before any entry is extracted.
    await expect(openBackup(memoryBackupRangeReader(zip))).rejects.toThrow();
  });

  it('stops extraction at the cancel token', async () => {
    const bytes = await builtZip();
    const opened = await openBackup(memoryBackupRangeReader(bytes), { chunkBytes: 2 });
    const token: BackupCancelToken = { cancelled: false };
    const sink: BackupChunkSink = {
      write(): void {
        token.cancelled = true;
      },
    };
    await expect(opened.extractStoredFile('1-a.txt', sink, token)).rejects.toThrow(BACKUP_CANCELLED);
  });
});

describe('backup integrity validation', () => {
  function replaceAllBytes(haystack: Uint8Array, from: string, to: string): Uint8Array {
    const needle = strToU8(from);
    const replacement = strToU8(to);
    expect(replacement.length).toBe(needle.length);
    const out = new Uint8Array(haystack);
    for (let i = 0; i + needle.length <= out.length; i += 1) {
      let match = true;
      for (let j = 0; j < needle.length; j += 1) {
        if (out[i + j] !== needle[j]) {
          match = false;
          break;
        }
      }
      if (match) out.set(replacement, i);
    }
    return out;
  }

  async function twoFileZip(): Promise<Uint8Array> {
    const catalog: Catalog = {
      nextId: 3,
      files: [record(1, { storedName: '1-a.txt' }), record(2, { storedName: '2-b.txt' })],
    };
    const built = await buildBackupZip(catalog, async (r) => strToU8(r.id === 1 ? 'aaaa' : 'bbbb'));
    return built.bytes;
  }

  it('rejects duplicate entry names instead of letting the last one win', async () => {
    const bytes = replaceAllBytes(await twoFileZip(), 'files/2-b.txt', 'files/1-a.txt');
    expect(() => parseBackupZip(bytes)).toThrow();
    await expect(openBackup(memoryBackupRangeReader(bytes))).rejects.toThrow();
  });

  it('rejects an archive whose local header name disagrees with the central directory', async () => {
    const bytes = await twoFileZip();
    const patched = new Uint8Array(bytes);
    // First occurrence of the name is the local header copy.
    const needle = strToU8('files/1-a.txt');
    outer: for (let i = 0; i + needle.length <= patched.length; i += 1) {
      for (let j = 0; j < needle.length; j += 1) {
        if (patched[i + j] !== needle[j]) continue outer;
      }
      patched[i + 6] = '9'.charCodeAt(0);
      break;
    }
    expect(() => parseBackupZip(patched)).toThrow();
    await expect(openBackup(memoryBackupRangeReader(patched))).rejects.toThrow();
  });

  it('rejects trailing bytes after the end record', async () => {
    const built = await twoFileZip();
    const padded = new Uint8Array(built.length + 3);
    padded.set(built, 0);
    expect(() => parseBackupZip(padded)).toThrow();
    await expect(openBackup(memoryBackupRangeReader(padded))).rejects.toThrow();
  });

  it('rejects an unsupported manifest version', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1, { storedName: '1-a.txt' })] };
    const zip = zipSync({
      'manifest.json': strToU8(JSON.stringify({ format: BACKUP_FORMAT, version: 2, createdAt: '', files: [] })),
      'catalog.json': strToU8(serializeCatalog(catalog)),
      'files/1-a.txt': strToU8('data'),
    });
    expect(() => parseBackupZip(zip)).toThrow();
    await expect(openBackup(memoryBackupRangeReader(zip))).rejects.toThrow();
  });

  it('rejects a manifest listing the same stored file twice', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1, { storedName: '1-a.txt' })] };
    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          format: BACKUP_FORMAT,
          version: 1,
          createdAt: '',
          files: [
            { storedName: '1-a.txt', trashed: false },
            { storedName: '1-a.txt', trashed: false },
          ],
        }),
      ),
      'catalog.json': strToU8(serializeCatalog(catalog)),
      'files/1-a.txt': strToU8('data'),
    });
    expect(() => parseBackupZip(zip)).toThrow();
    await expect(openBackup(memoryBackupRangeReader(zip))).rejects.toThrow();
  });

  it('rejects a manifest whose trashed flag disagrees with the catalog', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1, { storedName: '1-a.txt' })] };
    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          format: BACKUP_FORMAT,
          version: 1,
          createdAt: '',
          files: [{ storedName: '1-a.txt', trashed: true }],
        }),
      ),
      'catalog.json': strToU8(serializeCatalog(catalog)),
      'files/1-a.txt': strToU8('data'),
    });
    expect(() => parseBackupZip(zip)).toThrow();
    await expect(openBackup(memoryBackupRangeReader(zip))).rejects.toThrow();
  });

  it('rejects a corrupt catalog.json instead of reading it as an empty library', async () => {
    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({ format: BACKUP_FORMAT, version: 1, createdAt: '', files: [] }),
      ),
      'catalog.json': strToU8('this is not json {'),
      'files/1-a.txt': strToU8('data'),
    });
    expect(() => parseBackupZip(zip)).toThrow();
    await expect(openBackup(memoryBackupRangeReader(zip))).rejects.toThrow();
  });

  it('rejects a corrupt tasks.json instead of reading it as an empty store', async () => {
    const catalog: Catalog = { nextId: 2, files: [record(1, { storedName: '1-a.txt' })] };
    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({ format: BACKUP_FORMAT, version: 1, createdAt: '', files: [] }),
      ),
      'catalog.json': strToU8(serializeCatalog(catalog)),
      'tasks.json': strToU8('{"tasks": "nope"}'),
      'files/1-a.txt': strToU8('data'),
    });
    expect(() => parseBackupZip(zip)).toThrow();
    await expect(openBackup(memoryBackupRangeReader(zip))).rejects.toThrow();
  });

  it('rejects a truncated central directory at the claimed entry count', async () => {
    const bytes = new Uint8Array(await twoFileZip());
    const eocd = findZipEocd(bytes, 0);
    expect(eocd).not.toBeNull();
    if (!eocd) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // Claim only ten directory bytes fit the declared directory size.
    view.setUint32(eocd.eocdOffset! - 10, 10, true);
    expect(() => parseBackupZip(bytes)).toThrow();
  });
});
