import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-file-system', () => {
  type FakeEntry = {
    exists: boolean;
    size: number;
    hash?: string;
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
        hash: entry.corruptCopy ? `${entry.hash ?? ''}-corrupt` : entry.hash,
      };
      registry.set(dest.uri, copied);
      dest.exists = true;
      dest.size = copied.size;
    }

    async move(dest: File): Promise<void> {
      if (this.moveFails) throw new Error('move failed');
      const entry = registry.get(this.uri);
      if (!entry?.exists) throw new Error('move source missing');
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
      return this.children;
    }

    createDirectory(name: string): Directory {
      const dir = new Directory(this, name);
      this.children.push(dir);
      return dir;
    }

    createFile(name: string): File {
      const file = new File(this, name);
      this.children.push(file);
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
  MAX_STORED_BYTES,
  clampReadChars,
  collectFiles,
  collectFilesWithReport,
  eraseRecordFile,
  getLibraryRootUri,
  isMigratingLibrary,
  migrateLibrary,
  pickFolderFiles,
  pickFolderFilesDetailed,
  raceWithCancellation,
  readStoredBytes,
  reconcileLibraryFiles,
  setLibraryRoot,
} from './files';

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
  deleteFails?: boolean;
  moveFails?: boolean;
  corruptCopy?: boolean;
}

const fileRegistry = (File as unknown as { registry: Map<string, FakeStoredEntry> }).registry;

function setStored(uri: string, entry: Partial<FakeStoredEntry> = {}): void {
  fileRegistry.set(uri, { exists: entry.exists ?? true, size: entry.size ?? 0, ...entry });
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
});

describe('pickFolderFilesDetailed', () => {
  it('returns null when the picker is cancelled', async () => {
    await expect(pickFolderFilesDetailed()).resolves.toBeNull();
    await expect(pickFolderFiles()).resolves.toBeNull();
  });
});
