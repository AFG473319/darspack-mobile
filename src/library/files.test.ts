import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-file-system', () => {
  type FakeEntry = {
    exists: boolean;
    size: number;
    hash?: string;
    bytes?: Uint8Array;
    writeFails?: boolean;
    deleteFails?: boolean;
    moveFails?: boolean;
    corruptCopy?: boolean;
  };

  const registry = new Map<string, FakeEntry>();

  const uriOf = (part: unknown): string => {
    if (typeof part === 'string') return part;
    if (part && typeof part === 'object' && 'uri' in part) {
      return String((part as { uri: unknown }).uri);
    }
    return '';
  };

  const uriFromParts = (parts: unknown[]): string =>
    parts
      .map(uriOf)
      .filter(Boolean)
      .join('/')
      .replace(/\/+$/, '');

  class File {
    static registry = registry;

    uri: string;
    name: string;
    exists: boolean;
    size: number;
    deleteFails: boolean;
    moveFails: boolean;
    corruptCopy: boolean;

    constructor(...parts: unknown[]) {
      this.uri = uriFromParts(parts);
      this.name = this.uri.split('/').pop() ?? '';
      const entry = registry.get(this.uri);
      this.exists = entry?.exists ?? false;
      this.size = entry?.size ?? 0;
      this.deleteFails = entry?.deleteFails ?? false;
      this.moveFails = entry?.moveFails ?? false;
      this.corruptCopy = entry?.corruptCopy ?? false;
    }

    create(): void {
      const entry = registry.get(this.uri) ?? { exists: false, size: this.size };
      entry.exists = true;
      registry.set(this.uri, entry);
      this.exists = true;
    }

    delete(): void {
      if (this.deleteFails) throw new Error('delete failed');
      registry.delete(this.uri);
      this.exists = false;
    }

    async copy(dest: File): Promise<void> {
      const entry = registry.get(this.uri);
      if (!entry?.exists) throw new Error('copy source missing');
      const copied: FakeEntry = {
        exists: true,
        size: entry.size,
        bytes: entry.bytes,
        hash: entry.corruptCopy ? `${entry.hash ?? ''}-corrupt` : entry.hash,
      };
      registry.set(dest.uri, copied);
      dest.exists = true;
      dest.size = copied.size;
    }

    async move(dest: File): Promise<void> {
      const entry = registry.get(this.uri);
      // A live-entry flag lets a test arm a failure on a writer's
      // partial file after the writer has opened it.
      if (this.moveFails || entry?.moveFails) throw new Error('move failed');
      if (!entry?.exists) throw new Error('move source missing');
      // The platform move this fake models refuses an existing
      // destination, which is what sends publishPartialFile down its
      // set-aside path.
      if (registry.get(dest.uri)?.exists) throw new Error('move destination exists');
      registry.delete(this.uri);
      registry.set(dest.uri, entry);
      this.exists = false;
      dest.exists = true;
      dest.size = entry.size;
    }

    async digest(): Promise<string> {
      const entry = registry.get(this.uri);
      if (!entry?.exists || !entry.hash) throw new Error('digest unavailable');
      return entry.hash;
    }

    open(mode: number): {
      offset: number;
      readBytes(length: number): Promise<Uint8Array>;
      writeBytes(data: Uint8Array): Promise<void>;
      close(): void;
    } {
      // A read-open of a missing file fails, like a real filesystem.
      if (mode === 0 && !registry.get(this.uri)?.exists) {
        throw new Error('open source missing');
      }
      const self = this;
      let offset = 0;
      const entryFor = (): FakeEntry => {
        let entry = registry.get(self.uri);
        if (!entry) {
          entry = { exists: false, size: 0, bytes: new Uint8Array(0) };
          registry.set(self.uri, entry);
        }
        if (!entry.bytes) entry.bytes = new Uint8Array(entry.size);
        return entry;
      };
      return {
        get offset(): number {
          return offset;
        },
        set offset(value: number) {
          offset = value;
        },
        async readBytes(length: number): Promise<Uint8Array> {
          const bytes = entryFor().bytes ?? new Uint8Array(0);
          const out = bytes.subarray(offset, Math.min(bytes.length, offset + length));
          offset += out.length;
          return out;
        },
        async writeBytes(data: Uint8Array): Promise<void> {
          const entry = entryFor();
          if (entry.writeFails) throw new Error('write failed');
          const current = entry.bytes ?? new Uint8Array(0);
          const end = offset + data.length;
          const next = new Uint8Array(Math.max(current.length, end));
          next.set(current);
          next.set(data, offset);
          entry.bytes = next;
          entry.size = next.length;
          entry.exists = true;
          registry.set(self.uri, entry);
          self.exists = true;
          self.size = next.length;
          offset = end;
        },
        close(): void {},
      };
    }
  }

  class Directory {
    uri: string;
    name: string;
    children: Array<File | Directory> = [];

    constructor(...parts: unknown[]) {
      this.uri = uriFromParts(parts);
      this.name = this.uri.split('/').pop() ?? '';
    }

    create(): void {}

    list(): Array<File | Directory> {
      const seen = new Set(this.children.map((child) => child.uri));
      const derived: Array<File | Directory> = [];
      for (const [uri, entry] of registry) {
        if (!entry.exists) continue;
        const prefix = `${this.uri}/`;
        if (!uri.startsWith(prefix)) continue;
        if (uri.slice(prefix.length).includes('/')) continue;
        if (seen.has(uri)) continue;
        derived.push(new File(uri));
      }
      return [...this.children, ...derived];
    }

    createDirectory(name: string): Directory {
      const dir = new Directory(this, name);
      this.children.push(dir);
      return dir;
    }

    createFile(name: string): File {
      const file = new File(this, name);
      this.children.push(file);
      const entry = registry.get(file.uri) ?? { exists: false, size: 0 };
      entry.exists = true;
      registry.set(file.uri, entry);
      file.exists = true;
      return file;
    }

    static pickDirectoryAsync(): Promise<Directory | null> {
      return Promise.resolve(null);
    }
  }

  return {
    Directory,
    File,
    FileMode: { ReadOnly: 0, WriteOnly: 1 },
    Paths: { document: { uri: 'file:///document' }, cache: { uri: 'file:///cache' } },
  };
});

vi.mock('expo-sharing', () => ({}));

import { Directory, File } from 'expo-file-system';

import type { LibraryFile } from '../core/types';
import {
  IMPORT_CANCELLED,
  MAX_FOLDER_DIRECTORIES,
  MAX_FOLDER_ENTRIES,
  MAX_FOLDER_FILE_BYTES,
  MAX_FOLDER_TOTAL_BYTES,
  MAX_STORED_BYTES,
  PARTIAL_BACKUP_MARKER,
  beginLibraryFileOperation,
  clampReadChars,
  collectFiles,
  collectFilesWithReport,
  copyIntoLibrary,
  endLibraryFileOperation,
  eraseRecordFile,
  exportBackupToDirectory,
  extractTextDeep,
  getLibraryRootUri,
  isLibraryFileOperationActive,
  isMigratingLibrary,
  migrateLibrary,
  moveRecordFile,
  openDirectoryFileWriter,
  quarantineOrphanedStoredFiles,
  openStoredFileChunks,
  openStoredFileWriter,
  pdfExtractReadBytes,
  pickFolderFiles,
  pickFolderFilesDetailed,
  raceWithCancellation,
  readFileBytes,
  readStoredBytes,
  readStoredBytesBounded,
  readStoredFileBase64,
  reconcileLibraryFiles,
  restoreBackupEntryToStored,
  sampleTextFor,
  setLibraryRoot,
  storedFileChunkSource,
  sweepOrphanedStoredFiles,
  textExtractReadBytes,
  writeBytesToDirectory,
  writeStoredFile,
  writeStoredFileFromSource,
} from './files';
import { OPERATION_CANCELLED } from './streaming';
import { buildBackupZip, memoryBackupRangeReader, openBackup } from './backup';
import { strToU8, zipSync } from 'fflate';

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('raceWithCancellation', () => {
  it('resolves with the value when the token never fires', async () => {
    const token = { cancelled: false };
    await expect(raceWithCancellation(Promise.resolve(42), token)).resolves.toBe(42);
  });

  it('rejects with the cancelled marker as soon as the token fires', async () => {
    const token = { cancelled: false };
    const pending = deferred<number>();
    const raced = raceWithCancellation(pending.promise, token);
    token.cancelled = true;
    await expect(raced).rejects.toThrow(IMPORT_CANCELLED);
  });

  it('runs cleanup once the underlying work settles after a cancel', async () => {
    const token = { cancelled: false };
    const pending = deferred<number>();
    const cleanup = vi.fn();
    const raced = raceWithCancellation(pending.promise, token, cleanup);
    token.cancelled = true;
    await expect(raced).rejects.toThrow(IMPORT_CANCELLED);
    expect(cleanup).not.toHaveBeenCalled();
    pending.resolve(1);
    // Cleanup is chained off the settled promise; give the microtask
    // queue a turn to run it.
    await Promise.resolve();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('does not run cleanup when the work finishes before any cancel', async () => {
    const token = { cancelled: false };
    const cleanup = vi.fn();
    await expect(raceWithCancellation(Promise.resolve('ok'), token, cleanup)).resolves.toBe('ok');
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('clampReadChars stays within its range', () => {
    expect(clampReadChars(undefined)).toBe(16000);
    expect(clampReadChars(5)).toBeGreaterThanOrEqual(1000);
  });
});

// --- fake stored files -------------------------------------------------------

interface FakeStoredEntry {
  exists: boolean;
  size: number;
  hash?: string;
  bytes?: Uint8Array;
  writeFails?: boolean;
  deleteFails?: boolean;
  moveFails?: boolean;
  corruptCopy?: boolean;
}

const fileRegistry = (File as unknown as { registry: Map<string, FakeStoredEntry> }).registry;

function setStored(uri: string, entry: Partial<FakeStoredEntry> = {}): void {
  fileRegistry.set(uri, {
    exists: entry.exists ?? true,
    size: entry.size ?? entry.bytes?.length ?? 0,
    ...entry,
  });
}

function storedBytes(uri: string): Uint8Array {
  return fileRegistry.get(uri)?.bytes ?? new Uint8Array(0);
}

function partialUris(): string[] {
  return [...fileRegistry.entries()]
    .filter(([uri, entry]) => entry.exists && uri.includes('.darspack-partial-'))
    .map(([uri]) => uri);
}

function hasStored(uri: string): boolean {
  return fileRegistry.get(uri)?.exists ?? false;
}

const DEFAULT_LIBRARY = 'file:///document/darspack/library';
const DEFAULT_TRASH = 'file:///document/darspack/trash';
const OLD_LIBRARY = 'file:///old/library';
const NEW_LIBRARY = 'file:///new/library';

function makeRecord(overrides: Partial<LibraryFile> = {}): LibraryFile {
  return {
    id: 1,
    name: 'a.txt',
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 3,
    available: true,
    storedName: '1-a.txt',
    ...overrides,
  };
}

beforeEach(() => {
  fileRegistry.clear();
  setLibraryRoot(null);
  // Drain a gate leaked by a failed test so one failure cannot
  // silently poison every later case.
  for (let i = 0; i < 50 && isLibraryFileOperationActive() && !isMigratingLibrary(); i += 1) {
    endLibraryFileOperation();
  }
});

describe('readStoredBytes', () => {
  it('exports the stored-size cap', () => {
    expect(MAX_STORED_BYTES).toBe(512 * 1024 * 1024);
  });

  it('returns null for a missing file', async () => {
    await expect(readStoredBytes(makeRecord())).resolves.toBeNull();
  });

  it('throws for a stored file over the cap instead of truncating', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: MAX_STORED_BYTES + 1 });
    await expect(readStoredBytes(makeRecord())).rejects.toThrow();
  });
});

describe('readStoredBytesBounded', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('returns the actual bytes regardless of the size cached on the record', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('hello') });
    await expect(readStoredBytesBounded(makeRecord({ size: 999 }), 10)).resolves.toEqual(enc('hello'));
    await expect(readStoredBytesBounded(makeRecord({ size: 1 }), 10)).resolves.toEqual(enc('hello'));
  });

  it('throws when the actual size is over the caller cap', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('hello') });
    await expect(readStoredBytesBounded(makeRecord(), 4)).rejects.toThrow();
  });

  it('throws when the size changed under the read instead of trusting a prefix', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 10, bytes: enc('short') });
    await expect(readStoredBytesBounded(makeRecord(), 20)).rejects.toThrow();
  });

  it('detects an oversized file whose size is reported as zero', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 0, bytes: enc('hello') });
    await expect(readStoredBytesBounded(makeRecord(), 4)).rejects.toThrow();
    await expect(readStoredBytesBounded(makeRecord(), 10)).resolves.toEqual(enc('hello'));
  });

  it('returns null for a missing copy and rejects an invalid cap', async () => {
    await expect(readStoredBytesBounded(makeRecord(), 10)).resolves.toBeNull();
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('hello') });
    await expect(readStoredBytesBounded(makeRecord(), -1)).rejects.toThrow();
    await expect(readStoredBytesBounded(makeRecord(), Number.NaN)).rejects.toThrow();
  });
});

describe('readStoredFileBase64', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('encodes the actual stored bytes, ignoring the cached record size', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('hello') });
    await expect(readStoredFileBase64(makeRecord({ size: 999 }), 10)).resolves.toBe('aGVsbG8=');
  });

  it('returns null for a missing copy', async () => {
    await expect(readStoredFileBase64(makeRecord(), 10)).resolves.toBeNull();
  });

  it('throws when the actual size is over the cap before encoding', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 11, bytes: enc('hello') });
    await expect(readStoredFileBase64(makeRecord(), 10)).rejects.toThrow();
  });

  it('throws when an unknown-size stream crosses the cap while encoding', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 0, bytes: enc('0123456789') });
    await expect(readStoredFileBase64(makeRecord(), 4)).rejects.toThrow();
  });

  it('throws when the size changed under the read', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 10, bytes: enc('short') });
    await expect(readStoredFileBase64(makeRecord(), 20)).rejects.toThrow();
  });

  it('rejects an invalid cap and propagates cancellation', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('hello') });
    await expect(readStoredFileBase64(makeRecord(), -1)).rejects.toThrow();
    await expect(readStoredFileBase64(makeRecord(), Number.NaN)).rejects.toThrow();
    await expect(readStoredFileBase64(makeRecord(), 10, { cancelled: true })).rejects.toThrow(
      OPERATION_CANCELLED,
    );
  });
});

describe('eraseRecordFile', () => {
  it('is silent for a missing file', () => {
    expect(() => eraseRecordFile(makeRecord())).not.toThrow();
  });

  it('deletes an existing file', () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 3 });
    eraseRecordFile(makeRecord());
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(false);
  });

  it('throws when the delete fails', () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 3, deleteFails: true });
    expect(() => eraseRecordFile(makeRecord())).toThrow();
  });
});

describe('moveRecordFile', () => {
  it('moves an active file into the trash regardless of the record state', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 3 });
    await moveRecordFile(makeRecord(), true);
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(false);
    expect(hasStored(`${DEFAULT_TRASH}/1-a.txt`)).toBe(true);
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('moves a trashed file back into the library regardless of the record state', async () => {
    setStored(`${DEFAULT_TRASH}/1-a.txt`, { size: 3 });
    await moveRecordFile(makeRecord({ deletedAt: '2026-01-01T00:00:00.000Z' }), false);
    expect(hasStored(`${DEFAULT_TRASH}/1-a.txt`)).toBe(false);
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(true);
  });

  it('never deletes the only copy when the file already sits in the destination folder', async () => {
    setStored(`${DEFAULT_TRASH}/1-a.txt`, { size: 3 });
    await moveRecordFile(makeRecord({ deletedAt: '2026-01-01T00:00:00.000Z' }), true);
    expect(hasStored(`${DEFAULT_TRASH}/1-a.txt`)).toBe(true);
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(false);
  });

  it('removes a stale duplicate in the destination before moving', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 3 });
    setStored(`${DEFAULT_TRASH}/1-a.txt`, { size: 9 });
    await moveRecordFile(makeRecord(), true);
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(false);
    expect(hasStored(`${DEFAULT_TRASH}/1-a.txt`)).toBe(true);
  });
});

describe('migrateLibrary', () => {
  it('copies, verifies, persists before switching, then removes old copies', async () => {
    setLibraryRoot('file:///old');
    setStored(`${OLD_LIBRARY}/1-a.txt`, { size: 3, hash: 'abc' });
    let rootAtPersist: string | null = null;
    const persistNewRoot = vi.fn(async () => {
      rootAtPersist = getLibraryRootUri();
    });
    await migrateLibrary([makeRecord()], 'file:///new', { persistNewRoot });
    expect(persistNewRoot).toHaveBeenCalledTimes(1);
    expect(rootAtPersist).toBe('file:///old');
    expect(getLibraryRootUri()).toBe('file:///new');
    expect(hasStored(`${NEW_LIBRARY}/1-a.txt`)).toBe(true);
    expect(hasStored(`${OLD_LIBRARY}/1-a.txt`)).toBe(false);
    expect(isMigratingLibrary()).toBe(false);
  });

  it('refuses before copying when a destination already exists', async () => {
    setLibraryRoot('file:///old');
    setStored(`${OLD_LIBRARY}/1-a.txt`, { size: 3, hash: 'abc' });
    setStored(`${NEW_LIBRARY}/1-a.txt`, { size: 9, hash: 'pre-existing' });
    const persistNewRoot = vi.fn(async () => {});
    await expect(migrateLibrary([makeRecord()], 'file:///new', { persistNewRoot })).rejects.toThrow();
    expect(persistNewRoot).not.toHaveBeenCalled();
    expect(getLibraryRootUri()).toBe('file:///old');
    expect(hasStored(`${NEW_LIBRARY}/1-a.txt`)).toBe(true);
    expect(hasStored(`${OLD_LIBRARY}/1-a.txt`)).toBe(true);
    expect(isMigratingLibrary()).toBe(false);
  });

  it('removes only its own copies and keeps the old root when persisting fails', async () => {
    setLibraryRoot('file:///old');
    setStored(`${OLD_LIBRARY}/1-a.txt`, { size: 3, hash: 'abc' });
    const persistNewRoot = vi.fn(async () => {
      throw new Error('persist failed');
    });
    await expect(migrateLibrary([makeRecord()], 'file:///new', { persistNewRoot })).rejects.toThrow(
      'persist failed',
    );
    expect(getLibraryRootUri()).toBe('file:///old');
    expect(hasStored(`${NEW_LIBRARY}/1-a.txt`)).toBe(false);
    expect(hasStored(`${OLD_LIBRARY}/1-a.txt`)).toBe(true);
    expect(isMigratingLibrary()).toBe(false);
  });

  it('removes the new copy and keeps the old root on a verification mismatch', async () => {
    setLibraryRoot('file:///old');
    setStored(`${OLD_LIBRARY}/1-a.txt`, { size: 3, hash: 'abc', corruptCopy: true });
    await expect(migrateLibrary([makeRecord()], 'file:///new')).rejects.toThrow();
    expect(getLibraryRootUri()).toBe('file:///old');
    expect(hasStored(`${NEW_LIBRARY}/1-a.txt`)).toBe(false);
    expect(hasStored(`${OLD_LIBRARY}/1-a.txt`)).toBe(true);
    expect(isMigratingLibrary()).toBe(false);
  });

  it('rejects a second concurrent migration and releases the lock afterwards', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const persistNewRoot = vi.fn(() => gate);
    const pending = migrateLibrary([makeRecord()], 'file:///new', { persistNewRoot });
    expect(isMigratingLibrary()).toBe(true);
    await expect(migrateLibrary([makeRecord()], 'file:///other')).rejects.toThrow();
    expect(isMigratingLibrary()).toBe(true);
    release();
    await pending;
    expect(isMigratingLibrary()).toBe(false);
    expect(getLibraryRootUri()).toBe('file:///new');
  });
});

describe('library file operation gate', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('counts begin/end pairs and never drops below zero', () => {
    expect(isLibraryFileOperationActive()).toBe(false);
    expect(beginLibraryFileOperation()).toBe(true);
    expect(isLibraryFileOperationActive()).toBe(true);
    expect(beginLibraryFileOperation()).toBe(true);
    endLibraryFileOperation();
    expect(isLibraryFileOperationActive()).toBe(true);
    endLibraryFileOperation();
    expect(isLibraryFileOperationActive()).toBe(false);
    endLibraryFileOperation();
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('makes the orphan sweep a no-op while a writer holds the gate', async () => {
    setStored(`${DEFAULT_LIBRARY}/99-orphan.txt`, { size: 3 });
    const writer = await openStoredFileWriter('1-a.txt', false);
    expect(isLibraryFileOperationActive()).toBe(true);
    const during = await sweepOrphanedStoredFiles([makeRecord()]);
    expect(during).toEqual({ removed: [], failed: [], kept: 0 });
    expect(hasStored(`${DEFAULT_LIBRARY}/99-orphan.txt`)).toBe(true);
    expect(partialUris()).toHaveLength(1);
    await writer.abort();
    expect(isLibraryFileOperationActive()).toBe(false);
    const after = await sweepOrphanedStoredFiles([makeRecord()]);
    expect(after.removed).toEqual(['99-orphan.txt']);
    expect(hasStored(`${DEFAULT_LIBRARY}/99-orphan.txt`)).toBe(false);
    expect(partialUris()).toEqual([]);
  });

  it('releases the gate exactly once on finish and on double abort', async () => {
    const finished = await openStoredFileWriter('1-a.txt', false);
    await finished.write(enc('x'));
    expect(isLibraryFileOperationActive()).toBe(true);
    await finished.finish();
    expect(isLibraryFileOperationActive()).toBe(false);

    const aborted = await openStoredFileWriter('2-b.txt', false);
    await aborted.abort();
    await aborted.abort();
    expect(isLibraryFileOperationActive()).toBe(false);
    // A stray extra end after balanced writers must not mask a later op.
    expect(beginLibraryFileOperation()).toBe(true);
    expect(isLibraryFileOperationActive()).toBe(true);
    endLibraryFileOperation();
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('refuses migration while a writer is active, then lets the writer finish', async () => {
    setLibraryRoot('file:///old');
    setStored(`${OLD_LIBRARY}/1-a.txt`, { size: 3, hash: 'abc' });
    const writer = await openStoredFileWriter('1-a.txt', false);
    await expect(migrateLibrary([makeRecord()], 'file:///new')).rejects.toThrow();
    expect(getLibraryRootUri()).toBe('file:///old');
    expect(isLibraryFileOperationActive()).toBe(true);
    await writer.write(enc('abc'));
    const dest = await writer.finish();
    expect(dest.name).toBe('1-a.txt');
    expect(storedBytes(`${OLD_LIBRARY}/1-a.txt`)).toEqual(enc('abc'));
    expect(isLibraryFileOperationActive()).toBe(false);
    expect(isMigratingLibrary()).toBe(false);
  });

  it('refuses new operations and the sweep while a migration is running', async () => {
    setLibraryRoot('file:///old');
    setStored(`${OLD_LIBRARY}/1-a.txt`, { size: 3, hash: 'abc' });
    setStored(`${OLD_LIBRARY}/99-orphan.txt`, { size: 3 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = migrateLibrary([makeRecord()], 'file:///new', {
      persistNewRoot: () => gate,
    });
    expect(isMigratingLibrary()).toBe(true);
    expect(isLibraryFileOperationActive()).toBe(true);
    expect(beginLibraryFileOperation()).toBe(false);
    await expect(openStoredFileWriter('2-b.txt', false)).rejects.toThrow();
    await expect(writeStoredFile('2-b.txt', false, enc('x'))).rejects.toThrow();
    await expect(copyIntoLibrary('file:///picked/source.txt', '2-b.txt')).rejects.toThrow();
    const sweep = await sweepOrphanedStoredFiles([makeRecord()]);
    expect(sweep).toEqual({ removed: [], failed: [], kept: 0 });
    expect(hasStored(`${OLD_LIBRARY}/99-orphan.txt`)).toBe(true);
    release();
    await pending;
    expect(isMigratingLibrary()).toBe(false);
    expect(isLibraryFileOperationActive()).toBe(false);
    expect(getLibraryRootUri()).toBe('file:///new');
  });
});

describe('reconcileLibraryFiles', () => {
  it('marks a record available when the file sits in its expected folder', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 3 });
    const record = makeRecord({ available: false });
    const result = await reconcileLibraryFiles([record]);
    expect(result[0]?.available).toBe(true);
    expect(record.available).toBe(false);
  });

  it('moves a file found in the opposite folder into the expected one', async () => {
    // Active record whose file is currently in trash.
    setStored(`${DEFAULT_TRASH}/1-a.txt`, { size: 3 });
    const result = await reconcileLibraryFiles([makeRecord({ available: false })]);
    expect(result[0]?.available).toBe(true);
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(true);
    expect(hasStored(`${DEFAULT_TRASH}/1-a.txt`)).toBe(false);
  });

  it('marks a record unavailable when the file is in neither folder', async () => {
    const result = await reconcileLibraryFiles([makeRecord()]);
    expect(result[0]?.available).toBe(false);
  });

  it('never throws per record: a failed move falls back to the expected check', async () => {
    setStored(`${DEFAULT_TRASH}/1-a.txt`, { size: 3, moveFails: true });
    const result = await reconcileLibraryFiles([makeRecord()]);
    expect(result[0]?.available).toBe(false);
  });
});

// --- folder collection ---------------------------------------------------------

type FakeDirectory = Directory & { children: Array<File | Directory> };

function fakeDirectory(children: Array<File | Directory> = []): FakeDirectory {
  const dir = new Directory('file:///picked') as unknown as FakeDirectory;
  dir.children = children;
  return dir;
}

function fakeFile(name: string): File {
  return new File(`file:///picked/${name}`);
}

function sizedFakeFile(name: string, size: number): File {
  setStored(`file:///picked/${name}`, { size });
  return fakeFile(name);
}

describe('collectFilesWithReport', () => {
  it('collects a small tree without truncation', () => {
    const dir = fakeDirectory([fakeFile('a.txt'), fakeDirectory([fakeFile('b.txt')])]);
    const report = collectFilesWithReport(dir);
    expect(report.files.map((f) => f.name)).toEqual(['a.txt', 'b.txt']);
    expect(report.truncated).toBe(false);
    expect(report.reason).toBeNull();
    expect(collectFiles(dir)).toHaveLength(2);
  });

  it('reports count truncation only when a file is actually skipped', () => {
    const many = (n: number) => fakeDirectory(Array.from({ length: n }, (_, i) => fakeFile(`f${i}.txt`)));
    const over = collectFilesWithReport(many(501));
    expect(over.files).toHaveLength(500);
    expect(over.truncated).toBe(true);
    expect(over.reason).toBe('count');

    const exact = collectFilesWithReport(many(500));
    expect(exact.files).toHaveLength(500);
    expect(exact.truncated).toBe(false);
    expect(exact.reason).toBeNull();
  });

  it('reports depth truncation only when a file below the cap is skipped', () => {
    let deep: FakeDirectory = fakeDirectory([fakeFile('deep.txt')]);
    for (let i = 0; i < 5; i += 1) deep = fakeDirectory([deep]);
    const report = collectFilesWithReport(deep);
    expect(report.files).toHaveLength(0);
    expect(report.truncated).toBe(true);
    expect(report.reason).toBe('depth');

    let emptyDeep: FakeDirectory = fakeDirectory([]);
    for (let i = 0; i < 5; i += 1) emptyDeep = fakeDirectory([emptyDeep]);
    const withEmpty = collectFilesWithReport(fakeDirectory([fakeFile('top.txt'), emptyDeep]));
    expect(withEmpty.files.map((f) => f.name)).toEqual(['top.txt']);
    expect(withEmpty.truncated).toBe(false);
    expect(withEmpty.reason).toBeNull();
  });

  it('collects shallow files before deep ones regardless of child order', () => {
    const deep = fakeDirectory([fakeFile('deep.txt')]);
    // Depth-first order would visit the deep branch first.
    const report = collectFilesWithReport(fakeDirectory([deep, fakeFile('shallow.txt')]));
    expect(report.files.map((f) => f.name)).toEqual(['shallow.txt', 'deep.txt']);
    expect(report.truncated).toBe(false);
  });

  it('lets a shallow sibling in before a deep branch fills the count cap', () => {
    const deepKids = Array.from({ length: 600 }, (_, i) => fakeFile(`d${i}.txt`));
    const dir = fakeDirectory([fakeDirectory(deepKids), fakeFile('shallow.txt')]);
    const report = collectFilesWithReport(dir);
    expect(report.files).toHaveLength(500);
    expect(report.files[0]?.name).toBe('shallow.txt');
    expect(report.truncated).toBe(true);
    expect(report.reason).toBe('count');
  });

  it('skips a file over the per-file size cap with a size reason and keeps going', () => {
    const dir = fakeDirectory([
      sizedFakeFile('big.bin', MAX_FOLDER_FILE_BYTES + 1),
      fakeFile('small.txt'),
    ]);
    const report = collectFilesWithReport(dir);
    expect(report.files.map((f) => f.name)).toEqual(['small.txt']);
    expect(report.truncated).toBe(true);
    expect(report.reason).toBe('size');
  });

  it('skips a file that would exceed the summed size budget with a size reason', () => {
    // Two per-file-maximum files exactly fill the summed budget, so
    // even a 1-byte file after them is skipped for size.
    const dir = fakeDirectory([
      sizedFakeFile('a.bin', MAX_FOLDER_FILE_BYTES),
      sizedFakeFile('b.bin', MAX_FOLDER_FILE_BYTES),
      sizedFakeFile('c.txt', 1),
    ]);
    const report = collectFilesWithReport(dir);
    expect(report.files.map((f) => f.name)).toEqual(['a.bin', 'b.bin']);
    expect(report.truncated).toBe(true);
    expect(report.reason).toBe('size');
  });

  it('reports count truncation when the scanned-entries budget runs out', () => {
    const dirs = Array.from({ length: MAX_FOLDER_ENTRIES + 1 }, () => fakeDirectory([]));
    const report = collectFilesWithReport(fakeDirectory(dirs));
    expect(report.files).toHaveLength(0);
    expect(report.truncated).toBe(true);
    expect(report.reason).toBe('count');
  });

  it('reports count truncation when the visited-directories budget runs out', () => {
    const dirs = Array.from({ length: MAX_FOLDER_DIRECTORIES + 1 }, () => fakeDirectory([]));
    const report = collectFilesWithReport(fakeDirectory(dirs));
    expect(report.files).toHaveLength(0);
    expect(report.truncated).toBe(true);
    expect(report.reason).toBe('count');
  });

  it('reports depth when the too-deep probe exhausts its scan budget', () => {
    const wide = fakeDirectory(
      Array.from({ length: MAX_FOLDER_ENTRIES + 1 }, () => fakeDirectory([])),
    );
    let deep: FakeDirectory = wide;
    for (let i = 0; i < 5; i += 1) deep = fakeDirectory([deep]);
    const report = collectFilesWithReport(deep);
    expect(report.files).toHaveLength(0);
    expect(report.truncated).toBe(true);
    expect(report.reason).toBe('depth');
  });
});

describe('pickFolderFilesDetailed', () => {
  it('returns null when the picker is cancelled', async () => {
    await expect(pickFolderFilesDetailed()).resolves.toBeNull();
    await expect(pickFolderFiles()).resolves.toBeNull();
  });
});

// --- chunked writers / cleanup -------------------------------------------------

describe('writeStoredFile', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('writes bytes as the stored file, replacing any existing copy', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('old-bytes') });
    const dest = await writeStoredFile('1-a.txt', false, enc('new-bytes'));
    expect(dest.name).toBe('1-a.txt');
    expect(storedBytes(`${DEFAULT_LIBRARY}/1-a.txt`)).toEqual(enc('new-bytes'));
    expect(partialUris()).toEqual([]);
  });

  it('writes into the trash folder when asked', async () => {
    await writeStoredFile('2-b.txt', true, enc('trash-bytes'));
    expect(storedBytes(`${DEFAULT_TRASH}/2-b.txt`)).toEqual(enc('trash-bytes'));
    expect(hasStored(`${DEFAULT_LIBRARY}/2-b.txt`)).toBe(false);
  });

  it('removes the partial file and keeps the old copy when cancelled mid-write', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('keep-me') });
    const token = { cancelled: true };
    await expect(writeStoredFile('1-a.txt', false, enc('partial'), token)).rejects.toThrow(
      IMPORT_CANCELLED,
    );
    expect(storedBytes(`${DEFAULT_LIBRARY}/1-a.txt`)).toEqual(enc('keep-me'));
    expect(partialUris()).toEqual([]);
  });
});

describe('writeStoredFileFromSource', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('publishes the destination only after the source is exhausted', async () => {
    const parts = [enc('ab'), enc('cdef')];
    let index = 0;
    const dest = await writeStoredFileFromSource('3-c.txt', false, async () => parts[index++] ?? null, {
      expectedBytes: 6,
    });
    expect(dest.name).toBe('3-c.txt');
    expect(storedBytes(`${DEFAULT_LIBRARY}/3-c.txt`)).toEqual(enc('abcdef'));
    expect(partialUris()).toEqual([]);
  });

  it('rejects and cleans up when the source fails midway', async () => {
    let calls = 0;
    const pull = async (): Promise<Uint8Array | null> => {
      calls += 1;
      if (calls === 1) return enc('chunk');
      throw new Error('source died');
    };
    await expect(writeStoredFileFromSource('4-d.txt', false, pull)).rejects.toThrow('source died');
    expect(hasStored(`${DEFAULT_LIBRARY}/4-d.txt`)).toBe(false);
    expect(partialUris()).toEqual([]);
  });

  it('rejects and cleans up when the byte count misses the expected size', async () => {
    const pull = async (): Promise<Uint8Array | null> => enc('ab');
    await expect(
      writeStoredFileFromSource('5-e.txt', false, pull, { expectedBytes: 5 }),
    ).rejects.toThrow();
    expect(hasStored(`${DEFAULT_LIBRARY}/5-e.txt`)).toBe(false);
    expect(partialUris()).toEqual([]);
  });
});

describe('writer expected-size enforcement', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('finish rejects an under-written file and preserves the previous destination', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('old-bytes') });
    const writer = await openStoredFileWriter('1-a.txt', false, undefined, { expectedBytes: 5 });
    expect(isLibraryFileOperationActive()).toBe(true);
    await writer.write(enc('abc'));
    await expect(writer.finish()).rejects.toThrow();
    expect(storedBytes(`${DEFAULT_LIBRARY}/1-a.txt`)).toEqual(enc('old-bytes'));
    expect(partialUris()).toEqual([]);
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('write rejects a chunk that would pass the expected size without settling the writer', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('old-bytes') });
    const writer = await openStoredFileWriter('1-a.txt', false, undefined, { expectedBytes: 3 });
    await writer.write(enc('ab'));
    await expect(writer.write(enc('cd'))).rejects.toThrow();
    // The overshooting chunk was refused before writing, and the
    // writer still owns its partial file until it is settled.
    expect(isLibraryFileOperationActive()).toBe(true);
    expect(partialUris()).toHaveLength(1);
    await writer.abort();
    expect(isLibraryFileOperationActive()).toBe(false);
    expect(storedBytes(`${DEFAULT_LIBRARY}/1-a.txt`)).toEqual(enc('old-bytes'));
    expect(partialUris()).toEqual([]);
  });

  it('rejects invalid expected sizes without taking the gate or creating a file', async () => {
    for (const bad of [-1, 1.5, Number.NaN]) {
      await expect(
        openStoredFileWriter('1-a.txt', false, undefined, { expectedBytes: bad }),
      ).rejects.toThrow();
    }
    const pull = vi.fn(async (): Promise<Uint8Array | null> => enc('x'));
    await expect(
      writeStoredFileFromSource('2-b.txt', false, pull, { expectedBytes: -1 }),
    ).rejects.toThrow();
    expect(pull).not.toHaveBeenCalled();
    expect(isLibraryFileOperationActive()).toBe(false);
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(false);
    expect(hasStored(`${DEFAULT_LIBRARY}/2-b.txt`)).toBe(false);
    expect(partialUris()).toEqual([]);
  });

  it('directory writer enforces the expected size and preserves an existing destination', async () => {
    const DIR = 'file:///picked';
    setStored(`${DIR}/note.txt`, { bytes: enc('keep-me') });
    const writer = await openDirectoryFileWriter(DIR, 'note.txt', 'text/plain', undefined, {
      expectedBytes: 4,
    });
    await writer.write(enc('ab'));
    await expect(writer.finish()).rejects.toThrow();
    expect(storedBytes(`${DIR}/note.txt`)).toEqual(enc('keep-me'));
    expect(partialUris()).toEqual([]);
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('streaming source that overshoots the expected size preserves the previous destination', async () => {
    setStored(`${DEFAULT_LIBRARY}/5-e.txt`, { bytes: enc('old-bytes') });
    const parts = [enc('abcd'), enc('ef')];
    let index = 0;
    await expect(
      writeStoredFileFromSource('5-e.txt', false, async () => parts[index++] ?? null, {
        expectedBytes: 5,
      }),
    ).rejects.toThrow();
    expect(storedBytes(`${DEFAULT_LIBRARY}/5-e.txt`)).toEqual(enc('old-bytes'));
    expect(partialUris()).toEqual([]);
    expect(isLibraryFileOperationActive()).toBe(false);
  });
});

describe('publishPartialFile through writers', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('replaces an existing destination through the set-aside move', async () => {
    // The fake move refuses an existing destination, so a successful
    // replace here can only come from the set-aside publish path.
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('old-bytes') });
    await writeStoredFile('1-a.txt', false, enc('new-bytes'));
    expect(storedBytes(`${DEFAULT_LIBRARY}/1-a.txt`)).toEqual(enc('new-bytes'));
    expect(partialUris()).toEqual([]);
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('restores the previous destination when the publish move after set-aside fails', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('old-bytes') });
    const writer = await openStoredFileWriter('1-a.txt', false);
    await writer.write(enc('new-bytes'));
    const partialUri = partialUris()[0];
    expect(partialUri).toContain('.darspack-partial-');
    const partialEntry = partialUri ? fileRegistry.get(partialUri) : undefined;
    if (partialEntry) partialEntry.moveFails = true;
    await expect(writer.finish()).rejects.toThrow();
    expect(storedBytes(`${DEFAULT_LIBRARY}/1-a.txt`)).toEqual(enc('old-bytes'));
    expect(partialUris()).toEqual([]);
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('creates no destination when the move fails and none existed before', async () => {
    const writer = await openStoredFileWriter('1-a.txt', false);
    await writer.write(enc('new-bytes'));
    const partialUri = partialUris()[0];
    const partialEntry = partialUri ? fileRegistry.get(partialUri) : undefined;
    if (partialEntry) partialEntry.moveFails = true;
    await expect(writer.finish()).rejects.toThrow();
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(false);
    expect(partialUris()).toEqual([]);
    expect(isLibraryFileOperationActive()).toBe(false);
  });
});

describe('writeBytesToDirectory', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
  const DIR = 'file:///picked';

  it('writes the named file in the folder', async () => {
    const dest = await writeBytesToDirectory(DIR, 'note.txt', enc('hello'), 'text/plain');
    expect(dest.name).toBe('note.txt');
    expect(storedBytes(`${DIR}/note.txt`)).toEqual(enc('hello'));
    expect(partialUris()).toEqual([]);
  });

  it('leaves no partial file behind on cancel', async () => {
    await expect(
      writeBytesToDirectory(DIR, 'note.txt', enc('hello'), 'text/plain', { cancelled: true }),
    ).rejects.toThrow(IMPORT_CANCELLED);
    expect(hasStored(`${DIR}/note.txt`)).toBe(false);
    expect(partialUris()).toEqual([]);
  });
});

describe('openStoredFileChunks', () => {
  it('returns null for a missing copy and streams a present one twice', async () => {
    await expect(openStoredFileChunks(makeRecord())).resolves.toBeNull();
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: new TextEncoder().encode('stream-me') });
    const source = await openStoredFileChunks(makeRecord());
    expect(source?.size).toBe(9);
    const collect = async (): Promise<Uint8Array> => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of source?.open() ?? []) chunks.push(chunk);
      let total = 0;
      for (const c of chunks) total += c.length;
      const out = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      return out;
    };
    expect(await collect()).toEqual(new TextEncoder().encode('stream-me'));
    expect(await collect()).toEqual(new TextEncoder().encode('stream-me'));
  });

  it('throws for a stored file over the cap', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: MAX_STORED_BYTES + 1 });
    await expect(openStoredFileChunks(makeRecord())).rejects.toThrow();
  });

  it('storedFileChunkSource reports the actual size and streams the copy', async () => {
    await expect(storedFileChunkSource(makeRecord())).resolves.toBeNull();
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: new TextEncoder().encode('stream-me') });
    const source = await storedFileChunkSource(makeRecord({ size: 999 }));
    expect(source?.size).toBe(9);
    const chunks: Uint8Array[] = [];
    for (;;) {
      const chunk = await source?.pull();
      if (!chunk) break;
      chunks.push(chunk);
    }
    expect(chunks).toEqual([new TextEncoder().encode('stream-me')]);
    await expect(source?.pull()).resolves.toBeNull();
  });
});

describe('sweepOrphanedStoredFiles', () => {
  it('removes unreferenced files and keeps every referenced copy', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 3 });
    setStored(`${DEFAULT_LIBRARY}/99-orphan.txt`, { size: 3 });
    setStored(`${DEFAULT_TRASH}/2-b.txt`, { size: 3 });
    setStored(`${DEFAULT_TRASH}/88-stale.txt`, { size: 3 });
    const active = makeRecord();
    const trashed = makeRecord({ id: 2, storedName: '2-b.txt', deletedAt: '2026-01-01T00:00:00.000Z' });
    const report = await sweepOrphanedStoredFiles([active, trashed]);
    expect(report.removed.sort()).toEqual(['88-stale.txt', '99-orphan.txt']);
    expect(report.failed).toEqual([]);
    expect(report.kept).toBe(2);
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(true);
    expect(hasStored(`${DEFAULT_TRASH}/2-b.txt`)).toBe(true);
    expect(hasStored(`${DEFAULT_LIBRARY}/99-orphan.txt`)).toBe(false);
    expect(hasStored(`${DEFAULT_TRASH}/88-stale.txt`)).toBe(false);
  });

  it('keeps the placeholder name of a record without a stored name', async () => {
    setStored(`${DEFAULT_LIBRARY}/5-file`, { size: 1 });
    const bare = makeRecord({ id: 5 });
    delete (bare as { storedName?: string }).storedName;
    const report = await sweepOrphanedStoredFiles([bare]);
    expect(report.removed).toEqual([]);
    expect(report.kept).toBe(1);
    expect(hasStored(`${DEFAULT_LIBRARY}/5-file`)).toBe(true);
  });

  it('reports delete failures without throwing', async () => {
    setStored(`${DEFAULT_LIBRARY}/77-stuck.txt`, { size: 3, deleteFails: true });
    setStored(`${DEFAULT_LIBRARY}/78-gone.txt`, { size: 3 });
    const report = await sweepOrphanedStoredFiles([]);
    expect(report.failed).toEqual(['77-stuck.txt']);
    expect(report.removed).toEqual(['78-gone.txt']);
    expect(hasStored(`${DEFAULT_LIBRARY}/77-stuck.txt`)).toBe(true);
  });
});

// --- backup export / restore through files -------------------------------------

describe('exportBackupToDirectory / restoreBackupEntryToStored', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
  const DIR = 'file:///backups';
  const WHEN = new Date(Date.UTC(2026, 11, 15, 14, 30, 22));

  it('streams a backup under a unique timestamped name that reopens', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('stored-content') });
    const catalog = { nextId: 2, files: [makeRecord({ size: 14 })] };
    const result = await exportBackupToDirectory(DIR, catalog, undefined, { now: WHEN });
    expect(result.included).toBe(1);
    expect(result.missing).toBe(0);
    expect(result.file.name).toBe('darspack-backup-2026-12-15-143022.zip');

    const bytes = storedBytes(`${DIR}/darspack-backup-2026-12-15-143022.zip`);
    const opened = await openBackup(memoryBackupRangeReader(bytes));
    expect(opened.catalog.files).toHaveLength(1);
    const chunks: Uint8Array[] = [];
    await opened.extractStoredFile('1-a.txt', {
      write: (chunk) => {
        chunks.push(chunk);
      },
    });
    expect(chunks).toEqual([enc('stored-content')]);
  });

  it('second export in the same second gets a suffixed name', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('x') });
    const catalog = { nextId: 2, files: [makeRecord({ size: 1 })] };
    const first = await exportBackupToDirectory(DIR, catalog, undefined, { now: WHEN });
    const second = await exportBackupToDirectory(DIR, catalog, undefined, { now: WHEN });
    expect(first.file.name).toBe('darspack-backup-2026-12-15-143022.zip');
    expect(second.file.name).toBe('darspack-backup-2026-12-15-143022 (2).zip');
    expect(hasStored(`${DIR}/${first.file.name}`)).toBe(true);
    expect(hasStored(`${DIR}/${second.file.name}`)).toBe(true);
  });

  it('removes the reserved name and the partial file when the export is cancelled', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: enc('x') });
    const catalog = { nextId: 2, files: [makeRecord({ size: 1 })] };
    await expect(
      exportBackupToDirectory(DIR, catalog, undefined, { now: WHEN, token: { cancelled: true } }),
    ).rejects.toThrow(IMPORT_CANCELLED);
    expect(hasStored(`${DIR}/darspack-backup-2026-12-15-143022.zip`)).toBe(false);
    expect(partialUris()).toEqual([]);
    expect(isLibraryFileOperationActive()).toBe(false);

    // The reservation was released, so the same timestamp name is
    // available again instead of leaving a gap at the base name.
    const retry = await exportBackupToDirectory(DIR, catalog, undefined, { now: WHEN });
    expect(retry.file.name).toBe('darspack-backup-2026-12-15-143022.zip');
    expect(hasStored(`${DIR}/darspack-backup-2026-12-15-143022.zip`)).toBe(true);
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('skips an oversize entry, reports it as missing and cleans up the partial', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: MAX_STORED_BYTES + 1 });
    const catalog = { nextId: 2, files: [makeRecord({ size: MAX_STORED_BYTES + 1 })] };
    const result = await exportBackupToDirectory(DIR, catalog, undefined, { now: WHEN });
    expect(result.included).toBe(0);
    expect(result.missing).toBe(1);
    expect(hasStored(`${DIR}/darspack-backup-2026-12-15-143022.zip`)).toBe(true);
    expect(partialUris()).toEqual([]);
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('restores an entry into its stored file and cleans up on a missing entry', async () => {
    const catalog = { nextId: 2, files: [makeRecord({ size: 5 })] };
    const built = await buildBackupZip(catalog, async () => enc('rest!'));
    const opened = await openBackup(memoryBackupRangeReader(built.bytes));
    const dest = await restoreBackupEntryToStored(opened, '1-a.txt', '42-restored.txt', false);
    expect(dest.name).toBe('42-restored.txt');
    expect(storedBytes(`${DEFAULT_LIBRARY}/42-restored.txt`)).toEqual(enc('rest!'));
    expect(partialUris()).toEqual([]);

    await expect(
      restoreBackupEntryToStored(opened, 'nope.txt', '43-nope.txt', false),
    ).rejects.toThrow();
    expect(hasStored(`${DEFAULT_LIBRARY}/43-nope.txt`)).toBe(false);
    expect(partialUris()).toEqual([]);
  });
});

// --- bounded deep extraction -----------------------------------------------------

describe('extractTextDeep read bounds', () => {
  it('bounds plain-text reads by the character budget', () => {
    expect(textExtractReadBytes(16000, 10_000_000)).toBe(16000 * 4 + 8192);
    expect(textExtractReadBytes(16000, 1000)).toBe(1000);
    expect(textExtractReadBytes(16000, 0)).toBe(16000 * 4 + 8192);
    expect(textExtractReadBytes(32000, 10_000_000)).toBe(32000 * 4 + 8192);
  });

  it('bounds PDF reads between the floor and the ceiling', () => {
    const mib = 1024 * 1024;
    expect(pdfExtractReadBytes(16000, 100 * mib)).toBe(16000 * 256);
    expect(pdfExtractReadBytes(32000, 100 * mib)).toBe(32000 * 256);
    expect(pdfExtractReadBytes(1000, 100 * mib)).toBe(2 * mib);
    expect(pdfExtractReadBytes(16000, 500)).toBe(500);
  });

  it('extracts a small text file whole and reports truncation for a large one', async () => {
    setStored('file:///docs/small.txt', { bytes: new TextEncoder().encode('سلام دنیا') });
    const small = await extractTextDeep(new File('file:///docs/small.txt'), 'small.txt');
    expect(small.text).toBe('سلام دنیا');
    expect(small.truncated).toBe(false);

    const big = new Uint8Array(200_000).fill(97);
    setStored('file:///docs/big.txt', { bytes: big });
    const large = await extractTextDeep(new File('file:///docs/big.txt'), 'big.txt');
    expect(large.text).toHaveLength(16000);
    expect(large.truncated).toBe(true);
  });

  it('extracts PDF title and stream text from a small file', async () => {
    const pdf = [
      '%PDF-1.4',
      '1 0 obj<</Length 30>>stream',
      'BT (HelloWorld) Tj ET',
      'endstream endobj',
      'trailer<</Title (MyTitle)>>',
    ].join('\n');
    setStored('file:///docs/a.pdf', { bytes: new TextEncoder().encode(pdf) });
    const out = await extractTextDeep(new File('file:///docs/a.pdf'), 'a.pdf');
    expect(out.text).toContain('MyTitle');
    expect(out.text).toContain('HelloWorld');
  });

  it('propagates cancellation instead of returning empty text', async () => {
    setStored('file:///docs/small.txt', { bytes: new TextEncoder().encode('x') });
    await expect(
      extractTextDeep(new File('file:///docs/small.txt'), 'small.txt', 16000, { cancelled: true }),
    ).rejects.toThrow(IMPORT_CANCELLED);
  });
});

describe('bounded sampling and Office parts', () => {
  it('readFileBytes returns at most the requested prefix and honours cancel', async () => {
    setStored('file:///docs/prefix.txt', { bytes: new TextEncoder().encode('abcdefghij') });
    const file = new File('file:///docs/prefix.txt');
    expect(await readFileBytes(file, 4)).toEqual(new TextEncoder().encode('abcd'));
    expect(await readFileBytes(file, 100)).toEqual(new TextEncoder().encode('abcdefghij'));
    await expect(readFileBytes(file, 4, { cancelled: true })).rejects.toThrow(IMPORT_CANCELLED);
  });

  it('sampleTextFor bounds its text read to the sample budget', async () => {
    const big = new Uint8Array(200_000).fill(97);
    setStored('file:///docs/big.txt', { bytes: big });
    const sample = await sampleTextFor(new File('file:///docs/big.txt'), 'big.txt');
    expect(sample).toHaveLength(4000);
  });

  it('reads deflated Office parts through the bounded inflater', async () => {
    const zip = zipSync({
      'docProps/core.xml': strToU8('<cp:coreProperties><dc:title>علوم</dc:title></cp:coreProperties>'),
      'word/document.xml': strToU8('<w:document><w:body><w:p><w:r><w:t>فصل ۲ و تمرین</w:t></w:r></w:p></w:body></w:document>'),
      'word/media/image1.bin': new Uint8Array(64 * 1024).fill(7),
    });
    setStored('file:///docs/a.docx', { bytes: zip });
    const file = new File('file:///docs/a.docx');
    const sample = await sampleTextFor(file, 'a.docx');
    expect(sample).toContain('علوم');
    expect(sample).toContain('فصل ۲');
    const deep = await extractTextDeep(file, 'a.docx');
    expect(deep.text).toContain('فصل ۲');
    expect(deep.truncated).toBe(false);
  });

  it('reads stored Office parts by slicing the needed prefix', async () => {
    const zip = zipSync(
      {
        'docProps/core.xml': strToU8('<cp:coreProperties><dc:title>ریاضی</dc:title></cp:coreProperties>'),
        'word/document.xml': strToU8('<w:document><w:p><w:t>تمرین فصل ۳</w:t></w:p></w:document>'),
      },
      { level: 0 },
    );
    setStored('file:///docs/b.docx', { bytes: zip });
    const sample = await sampleTextFor(new File('file:///docs/b.docx'), 'b.docx');
    expect(sample).toContain('ریاضی');
    expect(sample).toContain('تمرین فصل ۳');
  });
});

describe('copyIntoLibrary', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('publishes the stored copy only after the copy completes', async () => {
    setStored('file:///picked/source.txt', { bytes: enc('picked-bytes') });
    const dest = await copyIntoLibrary('file:///picked/source.txt', '1-a.txt');
    expect(dest.name).toBe('1-a.txt');
    expect(storedBytes(`${DEFAULT_LIBRARY}/1-a.txt`)).toEqual(enc('picked-bytes'));
    expect(partialUris()).toEqual([]);
  });

  it('leaves no stored or partial file when the source is missing', async () => {
    await expect(copyIntoLibrary('file:///picked/absent.txt', '2-b.txt')).rejects.toThrow();
    expect(hasStored(`${DEFAULT_LIBRARY}/2-b.txt`)).toBe(false);
    expect(partialUris()).toEqual([]);
  });

  it('leaves nothing behind when cancelled', async () => {
    setStored('file:///picked/source.txt', { bytes: enc('picked-bytes') });
    await expect(
      copyIntoLibrary('file:///picked/source.txt', '3-c.txt', { cancelled: true }),
    ).rejects.toThrow(IMPORT_CANCELLED);
    expect(hasStored(`${DEFAULT_LIBRARY}/3-c.txt`)).toBe(false);
    expect(partialUris()).toEqual([]);
  });
});

describe('file safety regressions', () => {
  const encBytes = (text: string): Uint8Array => new TextEncoder().encode(text);
  it('never deletes set-aside replacement backups during an orphan sweep', async () => {
    const backupUri = `${DEFAULT_LIBRARY}/1-a.txt${PARTIAL_BACKUP_MARKER}-abc-1`;
    setStored(backupUri, { bytes: encBytes('only-surviving-copy') });
    const report = await sweepOrphanedStoredFiles([]);
    expect(report.removed).toEqual([]);
    expect(hasStored(backupUri)).toBe(true);
    expect(storedBytes(backupUri)).toEqual(encBytes('only-surviving-copy'));
  });

  it('restores the destination copy on a failed move instead of deleting it first', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { bytes: encBytes('source-bytes'), moveFails: true });
    setStored(`${DEFAULT_TRASH}/1-a.txt`, { bytes: encBytes('destination-bytes') });
    await expect(moveRecordFile(makeRecord(), true)).rejects.toThrow();
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(true);
    expect(storedBytes(`${DEFAULT_LIBRARY}/1-a.txt`)).toEqual(encBytes('source-bytes'));
    expect(hasStored(`${DEFAULT_TRASH}/1-a.txt`)).toBe(true);
    expect(storedBytes(`${DEFAULT_TRASH}/1-a.txt`)).toEqual(encBytes('destination-bytes'));
    expect(isLibraryFileOperationActive()).toBe(false);
  });

  it('moves differing opposite-folder copies to holding instead of deleting them', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 3, hash: 'hashA' });
    setStored(`${DEFAULT_TRASH}/1-a.txt`, { size: 5, hash: 'hashB' });
    const result = await reconcileLibraryFiles([makeRecord()]);
    expect(result[0]?.available).toBe(true);
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(true);
    expect(hasStored(`${DEFAULT_TRASH}/1-a.txt`)).toBe(false);
    expect(hasStored('file:///document/darspack/holding/1-a.txt')).toBe(true);
  });

  it('removes an opposite-folder copy only when its hash matches the expected copy', async () => {
    setStored(`${DEFAULT_LIBRARY}/1-a.txt`, { size: 3, hash: 'same' });
    setStored(`${DEFAULT_TRASH}/1-a.txt`, { size: 3, hash: 'same' });
    await reconcileLibraryFiles([makeRecord()]);
    expect(hasStored(`${DEFAULT_LIBRARY}/1-a.txt`)).toBe(true);
    expect(hasStored(`${DEFAULT_TRASH}/1-a.txt`)).toBe(false);
    expect(hasStored('file:///document/darspack/holding/1-a.txt')).toBe(false);
  });

  it('quarantineOrphanedStoredFiles stops on caller activity and keeps hold-relevant failures', async () => {
    setStored(`${DEFAULT_LIBRARY}/98-orphan.txt`, { size: 2 });
    setStored(`${DEFAULT_LIBRARY}/99-orphan.txt`, { size: 2 });
    let calls = 0;
    const report = await quarantineOrphanedStoredFiles([], { isBusy: () => (calls += 1) > 1 });
    expect(report.failed.length).toBeGreaterThan(0);
    expect(isLibraryFileOperationActive()).toBe(false);
    const stillInLibrary = [`${DEFAULT_LIBRARY}/98-orphan.txt`, `${DEFAULT_LIBRARY}/99-orphan.txt`].filter(hasStored);
    expect(stillInLibrary.length).toBe(1);
  });

  it('migrateLibrary moves old-root leftover unreferenced files into new-root holding', async () => {
    setLibraryRoot('file:///old');
    setStored(`${OLD_LIBRARY}/1-a.txt`, { size: 3, hash: 'abc' });
    setStored(`${OLD_LIBRARY}/99-orphan.txt`, { size: 3, hash: 'orph' });
    await migrateLibrary([makeRecord()], 'file:///new');
    expect(hasStored(`${NEW_LIBRARY}/1-a.txt`)).toBe(true);
    expect(hasStored(`${OLD_LIBRARY}/1-a.txt`)).toBe(false);
    expect(hasStored(`${OLD_LIBRARY}/99-orphan.txt`)).toBe(false);
    expect(hasStored('file:///new/holding/99-orphan.txt')).toBe(true);
  });
});
