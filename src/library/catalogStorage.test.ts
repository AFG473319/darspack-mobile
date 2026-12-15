import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMocks = vi.hoisted(() => ({
  getItem: vi.fn(async (_key: string): Promise<string | null> => null),
  setItem: vi.fn(async (_key: string, _value: string): Promise<void> => undefined),
  removeItem: vi.fn(async (_key: string): Promise<void> => undefined),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storageMocks }));

import { serializeCatalog, type Catalog } from './catalog';
import {
  CATALOG_BACKUP_KEY,
  CATALOG_CORRUPT_KEY,
  CATALOG_KEY,
  loadCatalog,
  loadCatalogDetailed,
  saveCatalog,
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
  it('reads a healthy primary copy without touching the other slots', async () => {
    store.set(CATALOG_KEY, serializeCatalog(sampleCatalog));
    const loaded = await loadCatalogDetailed();
    expect(loaded).toEqual({
      catalog: sampleCatalog,
      corrupt: false,
      recoveredFromBackup: false,
      quarantined: false,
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
    });
    expect(store.get(CATALOG_CORRUPT_KEY)).toBe(raw);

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
    });
    expect(store.get(CATALOG_CORRUPT_KEY)).toBe('{"files": 42}');
  });

  it('reports corruption when the backup copy is corrupt too', async () => {
    store.set(CATALOG_KEY, 'not json');
    store.set(CATALOG_BACKUP_KEY, 'also not json');
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual({ files: [], nextId: 1 });
    expect(loaded.corrupt).toBe(true);
    expect(loaded.recoveredFromBackup).toBe(false);
    expect(loaded.quarantined).toBe(true);
  });

  it('loadCatalog returns the recovered catalog through the detailed loader', async () => {
    store.set(CATALOG_KEY, 'not json');
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));
    expect(await loadCatalog()).toEqual(sampleCatalog);
  });

  it('never throws when storage reads fail', async () => {
    storageMocks.getItem.mockRejectedValue(new Error('storage unavailable'));
    await expect(loadCatalogDetailed()).resolves.toEqual({
      catalog: { files: [], nextId: 1 },
      corrupt: false,
      recoveredFromBackup: false,
      quarantined: false,
    });
  });
});

describe('saveCatalog', () => {
  it('writes the same serialized value to the primary and backup slots', async () => {
    await saveCatalog(sampleCatalog);
    const text = serializeCatalog(sampleCatalog);
    expect(store.get(CATALOG_KEY)).toBe(text);
    expect(store.get(CATALOG_BACKUP_KEY)).toBe(text);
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
    expect(store.get(CATALOG_BACKUP_KEY)).toBe(serializeCatalog(sampleCatalog));
  });
});
