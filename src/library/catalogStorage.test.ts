import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMocks = vi.hoisted(() => ({
  getItem: vi.fn(async (_key: string): Promise<string | null> => null),
  setItem: vi.fn(async (_key: string, _value: string): Promise<void> => undefined),
  removeItem: vi.fn(async (_key: string): Promise<void> => undefined),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storageMocks }));

import { parseCatalog, serializeCatalog, type Catalog } from './catalog';
import {
  CATALOG_BACKUP_KEY,
  CATALOG_CORRUPT_KEY,
  CATALOG_KEY,
  loadCatalog,
  loadCatalogDetailed,
  saveCatalog,
  saveCatalogDetailed,
} from './catalogStorage';

const store = new Map<string, string>();

const sampleCatalog: Catalog = {
  files: [
    {
      id: 3,
      name: 'b.pdf',
      originalName: 'b.pdf',
      subject: null,
      chapter: null,
      lesson: null,
      kind: null,
      size: 10,
      available: true,
    },
  ],
  nextId: 4,
};

const otherCatalog: Catalog = {
  files: [
    {
      id: 7,
      name: 'c.pdf',
      originalName: 'c.pdf',
      subject: null,
      chapter: null,
      lesson: null,
      kind: null,
      size: 20,
      available: true,
    },
  ],
  nextId: 8,
};

/** Stored form written by saveCatalog: catalog fields plus a generation tag. */
function tagged(catalog: Catalog, generation: number): string {
  return JSON.stringify({ files: catalog.files, nextId: catalog.nextId, storageGen: generation });
}

function generationOf(text: string | undefined): number {
  const raw = JSON.parse(text ?? '{}') as { storageGen?: unknown };
  if (typeof raw.storageGen !== 'number') throw new Error('stored value has no storageGen');
  return raw.storageGen;
}

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  storageMocks.getItem.mockImplementation(async (key) => store.get(key) ?? null);
  storageMocks.setItem.mockImplementation(async (key, value) => {
    store.set(key, value);
  });
  storageMocks.removeItem.mockImplementation(async (key) => {
    store.delete(key);
  });
});

describe('catalog storage keys', () => {
  it('uses stable keys for the primary, backup and quarantine slots', () => {
    expect(CATALOG_KEY).toBe('darspack.catalog.v1');
    expect(CATALOG_BACKUP_KEY).toBe('darspack.catalog.v1.backup');
    expect(CATALOG_CORRUPT_KEY).toBe('darspack.catalog.v1.corrupt');
  });
});

describe('loadCatalogDetailed', () => {
  it('reads a healthy legacy primary copy', async () => {
    store.set(CATALOG_KEY, serializeCatalog(sampleCatalog));
    const loaded = await loadCatalogDetailed();
    expect(loaded).toEqual({
      catalog: sampleCatalog,
      corrupt: false,
      recoveredFromBackup: false,
      quarantined: false,
      status: 'ok',
      source: 'primary',
      readFailed: false,
      primaryReadFailed: false,
      backupReadFailed: false,
      generation: 0,
      error: null,
    });
    expect(store.has(CATALOG_CORRUPT_KEY)).toBe(false);
  });

  it('reads a missing store as an empty, non-corrupt catalog', async () => {
    const loaded = await loadCatalogDetailed();
    expect(loaded).toEqual({
      catalog: { files: [], nextId: 1 },
      corrupt: false,
      recoveredFromBackup: false,
      quarantined: false,
      status: 'missing',
      source: 'none',
      readFailed: false,
      primaryReadFailed: false,
      backupReadFailed: false,
      generation: null,
      error: null,
    });
  });

  it('quarantines a corrupt primary once and recovers the backup', async () => {
    const raw = 'not json {{';
    store.set(CATALOG_KEY, raw);
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));

    const loaded = await loadCatalogDetailed();
    expect(loaded).toEqual({
      catalog: sampleCatalog,
      corrupt: true,
      recoveredFromBackup: true,
      quarantined: true,
      status: 'ok',
      source: 'backup',
      readFailed: false,
      primaryReadFailed: false,
      backupReadFailed: false,
      generation: 0,
      error: null,
    });
    expect(store.get(CATALOG_CORRUPT_KEY)).toBe(raw);
    // The losing primary slot is refilled from the recovered copy.
    expect(store.get(CATALOG_KEY)).toBe(serializeCatalog(sampleCatalog));

    // A later load must not overwrite the preserved copy.
    store.set(CATALOG_KEY, 'a different corrupt value');
    const reloaded = await loadCatalogDetailed();
    expect(reloaded.catalog).toEqual(sampleCatalog);
    expect(reloaded.corrupt).toBe(true);
    expect(reloaded.recoveredFromBackup).toBe(true);
    expect(reloaded.quarantined).toBe(false);
    expect(store.get(CATALOG_CORRUPT_KEY)).toBe(raw);
    const quarantineWrites = storageMocks.setItem.mock.calls.filter(
      (call) => call[0] === CATALOG_CORRUPT_KEY,
    );
    expect(quarantineWrites).toHaveLength(1);
  });

  it('reports corruption without fabricating a catalog when there is no usable backup', async () => {
    store.set(CATALOG_KEY, '{"files": 42}');
    const loaded = await loadCatalogDetailed();
    expect(loaded).toEqual({
      catalog: { files: [], nextId: 1 },
      corrupt: true,
      recoveredFromBackup: false,
      quarantined: true,
      status: 'corrupt',
      source: 'none',
      readFailed: false,
      primaryReadFailed: false,
      backupReadFailed: false,
      generation: null,
      error: null,
    });
    expect(store.get(CATALOG_CORRUPT_KEY)).toBe('{"files": 42}');
  });

  it('reports corruption when the backup copy is corrupt too', async () => {
    store.set(CATALOG_KEY, 'not json');
    store.set(CATALOG_BACKUP_KEY, 'also not json');
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual({ files: [], nextId: 1 });
    expect(loaded.corrupt).toBe(true);
    expect(loaded.status).toBe('corrupt');
    expect(loaded.source).toBe('none');
    expect(loaded.generation).toBeNull();
    expect(loaded.recoveredFromBackup).toBe(false);
    expect(loaded.quarantined).toBe(true);
  });

  it('loadCatalog returns the recovered catalog through the detailed loader', async () => {
    store.set(CATALOG_KEY, 'not json');
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));
    expect(await loadCatalog()).toEqual(sampleCatalog);
  });

  it('reports an explicit read failure when both slot reads fail', async () => {
    storageMocks.getItem.mockRejectedValue(new Error('storage unavailable'));
    await expect(loadCatalogDetailed()).resolves.toEqual({
      catalog: { files: [], nextId: 1 },
      corrupt: false,
      recoveredFromBackup: false,
      quarantined: false,
      status: 'read-failed',
      source: 'none',
      readFailed: true,
      primaryReadFailed: true,
      backupReadFailed: true,
      generation: null,
      error: 'storage unavailable',
    });
  });

  it('recovers the backup when only the primary read fails', async () => {
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));
    storageMocks.getItem.mockImplementation(async (key) => {
      if (key === CATALOG_KEY) throw new Error('primary unreadable');
      return store.get(key) ?? null;
    });
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.status).toBe('ok');
    expect(loaded.source).toBe('backup');
    expect(loaded.recoveredFromBackup).toBe(true);
    expect(loaded.corrupt).toBe(false);
    expect(loaded.readFailed).toBe(true);
    expect(loaded.primaryReadFailed).toBe(true);
    expect(loaded.backupReadFailed).toBe(false);
    expect(loaded.error).toBe('primary unreadable');
    // A slot that could not be read is never overwritten.
    expect(store.has(CATALOG_KEY)).toBe(false);
  });

  it('keeps the primary copy when only the backup read fails', async () => {
    store.set(CATALOG_KEY, serializeCatalog(sampleCatalog));
    storageMocks.getItem.mockImplementation(async (key) => {
      if (key === CATALOG_BACKUP_KEY) throw new Error('backup unreadable');
      return store.get(key) ?? null;
    });
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.status).toBe('ok');
    expect(loaded.source).toBe('primary');
    expect(loaded.readFailed).toBe(true);
    expect(loaded.primaryReadFailed).toBe(false);
    expect(loaded.backupReadFailed).toBe(true);
    expect(loaded.error).toBe('backup unreadable');
    expect(store.has(CATALOG_BACKUP_KEY)).toBe(false);
  });

  it('reports a read failure instead of a missing store when one slot fails and the other is absent', async () => {
    storageMocks.getItem.mockImplementation(async (key) => {
      if (key === CATALOG_KEY) throw new Error('primary unreadable');
      return store.get(key) ?? null;
    });
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual({ files: [], nextId: 1 });
    expect(loaded.status).toBe('read-failed');
    expect(loaded.source).toBe('none');
    expect(loaded.corrupt).toBe(false);
    expect(loaded.readFailed).toBe(true);
    expect(loaded.primaryReadFailed).toBe(true);
    expect(loaded.backupReadFailed).toBe(false);
    expect(loaded.generation).toBeNull();
  });

  it('reads a legacy backup copy when the primary slot is missing', async () => {
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.status).toBe('ok');
    expect(loaded.source).toBe('backup');
    expect(loaded.recoveredFromBackup).toBe(true);
    expect(loaded.generation).toBe(0);
  });

  it('prefers the newer backup copy over a valid older primary', async () => {
    store.set(CATALOG_KEY, tagged(sampleCatalog, 100));
    store.set(CATALOG_BACKUP_KEY, tagged(otherCatalog, 200));
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(otherCatalog);
    expect(loaded.source).toBe('backup');
    expect(loaded.recoveredFromBackup).toBe(true);
    expect(loaded.corrupt).toBe(false);
    expect(loaded.generation).toBe(200);
    // The stale primary slot is refilled from the newer backup copy.
    expect(store.get(CATALOG_KEY)).toBe(tagged(otherCatalog, 200));
  });

  it('prefers a newer primary copy over an older backup', async () => {
    store.set(CATALOG_KEY, tagged(otherCatalog, 300));
    store.set(CATALOG_BACKUP_KEY, tagged(sampleCatalog, 200));
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(otherCatalog);
    expect(loaded.source).toBe('primary');
    expect(loaded.recoveredFromBackup).toBe(false);
    expect(loaded.generation).toBe(300);
  });

  it('keeps the primary copy when both slots share a generation', async () => {
    store.set(CATALOG_KEY, tagged(sampleCatalog, 200));
    store.set(CATALOG_BACKUP_KEY, tagged(otherCatalog, 200));
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.source).toBe('primary');
    expect(loaded.generation).toBe(200);
  });

  it('ranks a legacy copy below a tagged copy', async () => {
    store.set(CATALOG_KEY, serializeCatalog(sampleCatalog));
    store.set(CATALOG_BACKUP_KEY, tagged(otherCatalog, 100));
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(otherCatalog);
    expect(loaded.source).toBe('backup');
    expect(loaded.generation).toBe(100);
  });

  it('refills a missing backup slot from a valid primary copy', async () => {
    const text = tagged(sampleCatalog, 150);
    store.set(CATALOG_KEY, text);
    const loaded = await loadCatalogDetailed();
    expect(loaded.source).toBe('primary');
    expect(store.get(CATALOG_BACKUP_KEY)).toBe(text);
  });
});

describe('saveCatalog', () => {
  it('writes the same tagged payload to the primary and backup slots', async () => {
    await saveCatalog(sampleCatalog);
    const primaryText = store.get(CATALOG_KEY);
    expect(store.get(CATALOG_BACKUP_KEY)).toBe(primaryText);
    expect(JSON.parse(primaryText ?? '{}')).toMatchObject({
      files: sampleCatalog.files,
      nextId: sampleCatalog.nextId,
    });
    expect(generationOf(primaryText)).toBeGreaterThan(0);
    // A plain legacy parse still reads the tagged payload.
    expect(parseCatalog(primaryText)).toEqual(sampleCatalog);
    expect(storageMocks.setItem.mock.calls.map((call) => call[0])).toEqual([
      CATALOG_KEY,
      CATALOG_BACKUP_KEY,
    ]);
  });

  it('rejects when the write fails, after attempting the backup slot', async () => {
    storageMocks.setItem.mockRejectedValue(new Error('disk full'));
    await expect(saveCatalog(sampleCatalog)).rejects.toThrow('disk full');
    expect(storageMocks.setItem.mock.calls.map((call) => call[0])).toEqual([
      CATALOG_KEY,
      CATALOG_BACKUP_KEY,
    ]);
  });

  it('still stores to the backup slot when only the primary write fails, then rejects', async () => {
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (key === CATALOG_KEY) throw new Error('primary full');
      store.set(key, value);
    });
    await expect(saveCatalog(sampleCatalog)).rejects.toThrow('primary full');
    expect(store.has(CATALOG_KEY)).toBe(false);
    expect(JSON.parse(store.get(CATALOG_BACKUP_KEY) ?? '{}')).toMatchObject({
      files: sampleCatalog.files,
      nextId: sampleCatalog.nextId,
    });
  });

  it('rejects when the backup write fails after the primary succeeded', async () => {
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (key === CATALOG_BACKUP_KEY) throw new Error('backup full');
      store.set(key, value);
    });
    await expect(saveCatalog(sampleCatalog)).rejects.toThrow('backup full');
    expect(JSON.parse(store.get(CATALOG_KEY) ?? '{}')).toMatchObject({
      files: sampleCatalog.files,
      nextId: sampleCatalog.nextId,
    });
    expect(store.has(CATALOG_BACKUP_KEY)).toBe(false);
  });

  it('loads the newer backup copy after a primary-only save failure', async () => {
    await saveCatalog(sampleCatalog);
    const firstGeneration = generationOf(store.get(CATALOG_KEY));

    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (key === CATALOG_KEY) throw new Error('primary full');
      store.set(key, value);
    });
    await expect(saveCatalog(otherCatalog)).rejects.toThrow('primary full');
    expect(generationOf(store.get(CATALOG_BACKUP_KEY))).toBeGreaterThan(firstGeneration);

    storageMocks.setItem.mockImplementation(async (key, value) => {
      store.set(key, value);
    });
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(otherCatalog);
    expect(loaded.status).toBe('ok');
    expect(loaded.source).toBe('backup');
    expect(loaded.recoveredFromBackup).toBe(true);
    expect(loaded.corrupt).toBe(false);
    expect(loaded.generation ?? 0).toBeGreaterThan(firstGeneration);
  });

  it('reports a partial save through saveCatalogDetailed without throwing', async () => {
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (key === CATALOG_KEY) throw new Error('primary full');
      store.set(key, value);
    });
    const result = await saveCatalogDetailed(sampleCatalog);
    expect(result.ok).toBe(false);
    expect(result.primaryWritten).toBe(false);
    expect(result.backupWritten).toBe(true);
    expect(result.generation).toBeGreaterThan(0);
    expect(result.error).toBe('primary full');
  });

  it('issues increasing generations even when the clock does not advance', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      await saveCatalog(sampleCatalog);
      const first = generationOf(store.get(CATALOG_KEY));
      await saveCatalog(otherCatalog);
      const second = generationOf(store.get(CATALOG_KEY));
      expect(second).toBeGreaterThan(first);
      const loaded = await loadCatalogDetailed();
      expect(loaded.catalog).toEqual(otherCatalog);
      expect(loaded.source).toBe('primary');
    } finally {
      clock.mockRestore();
    }
  });

  it('outranks an already stored payload with a far-future generation', async () => {
    store.set(CATALOG_KEY, tagged(sampleCatalog, 9999999999999));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      await saveCatalog(otherCatalog);
      expect(generationOf(store.get(CATALOG_KEY))).toBeGreaterThan(9999999999999);
      const loaded = await loadCatalogDetailed();
      expect(loaded.catalog).toEqual(otherCatalog);
      expect(loaded.source).toBe('primary');
    } finally {
      clock.mockRestore();
    }
  });

  it('issues distinct generations for concurrent saves', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(5000);
    try {
      const [first, second] = await Promise.all([
        saveCatalogDetailed(sampleCatalog),
        saveCatalogDetailed(otherCatalog),
      ]);
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      expect(second.generation).not.toBe(first.generation);
      const storedGenerations = [CATALOG_KEY, CATALOG_BACKUP_KEY].map((key) =>
        generationOf(store.get(key)),
      );
      for (const generation of storedGenerations) {
        expect([first.generation, second.generation]).toContain(generation);
      }
    } finally {
      clock.mockRestore();
    }
  });
});
