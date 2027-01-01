import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMocks = vi.hoisted(() => ({
  getItem: vi.fn(async (_key: string): Promise<string | null> => null),
  setItem: vi.fn(async (_key: string, _value: string): Promise<void> => undefined),
  removeItem: vi.fn(async (_key: string): Promise<void> => undefined),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storageMocks }));

import { parseCatalog, serializeCatalog, type Catalog } from './catalog';
import {
  CATALOG_BACKUP_CORRUPT_KEY,
  CATALOG_BACKUP_DIVERGENT_KEY,
  CATALOG_BACKUP_KEY,
  CATALOG_CORRUPT_KEY,
  CATALOG_DIVERGENT_KEY,
  CATALOG_KEY,
  CATALOG_REPAIRED_KEY,
  MAX_CATALOG_PAYLOAD_CHARS,
  MAX_CATALOG_WRITE_CHARS,
  clearCatalogWriteProtection,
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

function fnv1a32(text: string, seed: number): number {
  let hash = seed;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Stored form written by saveCatalog: catalog fields plus generation and checksum tags. */
function tagged(catalog: Catalog, generation: number): string {
  const core = JSON.stringify({ files: catalog.files, nextId: catalog.nextId, storageGen: generation });
  const checksum =
    fnv1a32(core, 0x811c9dc5).toString(16).padStart(8, '0') +
    fnv1a32(core, 0x9e3779b9).toString(16).padStart(8, '0');
  return JSON.stringify({
    files: catalog.files,
    nextId: catalog.nextId,
    storageGen: generation,
    storageChecksum: checksum,
  });
}

/** A tagged payload with no checksum field (must not be trusted at generation > 0). */
function taggedWithoutChecksum(catalog: Catalog, generation: number): string {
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
  clearCatalogWriteProtection();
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
    expect(CATALOG_BACKUP_CORRUPT_KEY).toBe('darspack.catalog.v1.backup.corrupt');
  });
});

describe('loadCatalogDetailed', () => {
  it('reads a healthy legacy primary copy', async () => {
    store.set(CATALOG_KEY, serializeCatalog(sampleCatalog));
    const loaded = await loadCatalogDetailed();
    expect(loaded).toEqual({
      catalog: sampleCatalog,
      corrupt: false,
      primaryCorrupt: false,
      backupCorrupt: false,
      repaired: false,
      slotsDisagree: false,
      recoveredFromBackup: false,
      quarantined: false,
      primaryPreserved: true,
      backupPreserved: true,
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
      primaryCorrupt: false,
      backupCorrupt: false,
      repaired: false,
      slotsDisagree: false,
      recoveredFromBackup: false,
      quarantined: false,
      primaryPreserved: true,
      backupPreserved: true,
      status: 'missing',
      source: 'none',
      readFailed: false,
      primaryReadFailed: false,
      backupReadFailed: false,
      generation: null,
      error: null,
    });
  });

  it('quarantines a corrupt primary and recovers the backup', async () => {
    const raw = 'not json {{';
    store.set(CATALOG_KEY, raw);
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));

    const loaded = await loadCatalogDetailed();
    expect(loaded).toEqual({
      catalog: sampleCatalog,
      corrupt: true,
      primaryCorrupt: true,
      backupCorrupt: false,
      repaired: false,
      slotsDisagree: false,
      recoveredFromBackup: true,
      quarantined: true,
      primaryPreserved: true,
      backupPreserved: true,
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

    // A later, distinct corruption of the refilled slot is
    // quarantined too (the newest unreadable payload replaces the
    // preserved copy), and the slot is refilled again.
    store.set(CATALOG_KEY, 'a different corrupt value');
    const reloaded = await loadCatalogDetailed();
    expect(reloaded.catalog).toEqual(sampleCatalog);
    expect(reloaded.corrupt).toBe(true);
    expect(reloaded.recoveredFromBackup).toBe(true);
    expect(reloaded.quarantined).toBe(true);
    expect(store.get(CATALOG_CORRUPT_KEY)).toBe('a different corrupt value');
    expect(store.get(CATALOG_KEY)).toBe(serializeCatalog(sampleCatalog));
    const quarantineWrites = storageMocks.setItem.mock.calls.filter(
      (call) => call[0] === CATALOG_CORRUPT_KEY,
    );
    expect(quarantineWrites).toHaveLength(2);
  });

  it('a load that finds the same corrupt text already quarantined does not rewrite it', async () => {
    store.set(CATALOG_KEY, 'still bad');
    store.set(CATALOG_CORRUPT_KEY, 'still bad');
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.quarantined).toBe(false);
    // Preserved already, so the refill still happens.
    expect(store.get(CATALOG_KEY)).toBe(serializeCatalog(sampleCatalog));
  });

  it('quarantines a corrupt backup and refills it from the primary', async () => {
    store.set(CATALOG_KEY, serializeCatalog(sampleCatalog));
    store.set(CATALOG_BACKUP_KEY, 'junk backup');
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.source).toBe('primary');
    expect(loaded.backupCorrupt).toBe(true);
    expect(loaded.corrupt).toBe(false);
    expect(loaded.quarantined).toBe(true);
    expect(store.get(CATALOG_BACKUP_CORRUPT_KEY)).toBe('junk backup');
    expect(store.get(CATALOG_BACKUP_KEY)).toBe(serializeCatalog(sampleCatalog));
  });

  it('does not refill a corrupt slot when quarantining it failed', async () => {
    store.set(CATALOG_KEY, 'bad primary');
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (key === CATALOG_CORRUPT_KEY) throw new Error('quarantine full');
      store.set(key, value);
    });
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.primaryCorrupt).toBe(true);
    expect(loaded.quarantined).toBe(false);
    // The corrupt slot keeps its contents: no blind overwrite.
    expect(store.get(CATALOG_KEY)).toBe('bad primary');
  });

  it('reports corruption without fabricating a catalog when there is no usable backup', async () => {
    store.set(CATALOG_KEY, '{"files": 42}');
    const loaded = await loadCatalogDetailed();
    expect(loaded).toEqual({
      catalog: { files: [], nextId: 1 },
      corrupt: true,
      primaryCorrupt: true,
      backupCorrupt: false,
      repaired: false,
      slotsDisagree: false,
      recoveredFromBackup: false,
      quarantined: true,
      primaryPreserved: true,
      backupPreserved: true,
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
    expect(loaded.primaryCorrupt).toBe(true);
    expect(loaded.backupCorrupt).toBe(true);
    expect(store.get(CATALOG_CORRUPT_KEY)).toBe('not json');
    expect(store.get(CATALOG_BACKUP_CORRUPT_KEY)).toBe('also not json');
  });

  it('reports slotsDisagree for divergent equal-generation copies', async () => {
    store.set(CATALOG_KEY, tagged(sampleCatalog, 200));
    store.set(CATALOG_BACKUP_KEY, tagged(otherCatalog, 200));
    const loaded = await loadCatalogDetailed();
    // Tie still goes to the primary, but the disagreement is reported
    // and neither slot is refilled over the other.
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.slotsDisagree).toBe(true);
    expect(store.get(CATALOG_BACKUP_KEY)).toBe(tagged(otherCatalog, 200));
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
      primaryCorrupt: false,
      backupCorrupt: false,
      repaired: false,
      slotsDisagree: false,
      recoveredFromBackup: false,
      quarantined: false,
      primaryPreserved: true,
      backupPreserved: true,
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
    // A load seeds the session generation state from the stored slots.
    await loadCatalogDetailed();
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

  it('writes a checksum that detects valid-JSON damage to a slot', async () => {
    await saveCatalog(sampleCatalog);
    const goodText = store.get(CATALOG_KEY);
    const raw = JSON.parse(goodText ?? '{}') as { files: Array<{ name: string }> };
    raw.files[0]!.name = 'tampered.pdf';
    store.set(CATALOG_KEY, JSON.stringify(raw));

    const loaded = await loadCatalogDetailed();
    // The damaged primary is corrupt despite valid JSON and a valid
    // generation; the intact backup wins and the primary is refilled
    // from it (after quarantine), never the other way round.
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.source).toBe('backup');
    expect(loaded.primaryCorrupt).toBe(true);
    expect(loaded.corrupt).toBe(true);
    expect(store.get(CATALOG_KEY)).toBe(store.get(CATALOG_BACKUP_KEY));
    expect(store.get(CATALOG_CORRUPT_KEY)).toContain('tampered.pdf');
  });

  it('prefers a checksum-valid copy over an untagged copy at the same generation', async () => {
    await saveCatalog(otherCatalog);
    const generation = generationOf(store.get(CATALOG_BACKUP_KEY));
    store.set(CATALOG_KEY, taggedWithoutChecksum(sampleCatalog, generation));
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(otherCatalog);
    expect(loaded.source).toBe('backup');
    expect(loaded.slotsDisagree).toBe(false);
  });

  it('refuses to overwrite a slot that was unreadable at load and is now newer', async () => {
    await saveCatalog(sampleCatalog);
    const firstGeneration = generationOf(store.get(CATALOG_BACKUP_KEY));

    // Load with the primary unreadable: the backup (generation
    // `firstGeneration`) is the loaded copy.
    storageMocks.getItem.mockImplementation(async (key) => {
      if (key === CATALOG_KEY) throw new Error('primary unreadable');
      return store.get(key) ?? null;
    });
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.primaryReadFailed).toBe(true);

    // The primary becomes readable again, holding a newer generation
    // than anything this session loaded or issued.
    storageMocks.getItem.mockImplementation(async (key) => store.get(key) ?? null);
    const newerText = tagged(otherCatalog, firstGeneration + 60000);
    store.set(CATALOG_KEY, newerText);
    const backupBefore = store.get(CATALOG_BACKUP_KEY);

    await expect(saveCatalog(sampleCatalog)).rejects.toThrow(/newer catalog copy/);
    // Neither slot was written.
    expect(store.get(CATALOG_KEY)).toBe(newerText);
    expect(store.get(CATALOG_BACKUP_KEY)).toBe(backupBefore);

    // An explicit reload adopts the newer copy and re-enables saves.
    const reloaded = await loadCatalogDetailed();
    expect(reloaded.catalog).toEqual(otherCatalog);
    await expect(saveCatalog(sampleCatalog)).resolves.toBeUndefined();
    expect(parseCatalog(store.get(CATALOG_KEY))).toEqual(sampleCatalog);
  });

  it('skips a still-unreadable slot on save and writes the other slot', async () => {
    await saveCatalog(sampleCatalog);
    const primaryBefore = store.get(CATALOG_KEY);

    storageMocks.getItem.mockImplementation(async (key) => {
      if (key === CATALOG_KEY) throw new Error('primary unreadable');
      return store.get(key) ?? null;
    });
    await loadCatalogDetailed();
    const result = await saveCatalogDetailed(otherCatalog);
    expect(result.ok).toBe(false);
    expect(result.primaryWritten).toBe(false);
    expect(result.backupWritten).toBe(true);
    expect(result.error).toBe('primary unreadable');
    // The unread slot was preserved byte for byte.
    expect(store.get(CATALOG_KEY)).toBe(primaryBefore);
    expect(parseCatalog(store.get(CATALOG_BACKUP_KEY))).toEqual(otherCatalog);

    // loadCatalogDetailed with the mock restored re-adopts newest state.
    storageMocks.getItem.mockImplementation(async (key) => store.get(key) ?? null);
    clearCatalogWriteProtection();
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(otherCatalog);
    expect(loaded.source).toBe('backup');
  });

  it('clearCatalogWriteProtection lets an explicit fresh save write both slots', async () => {
    await saveCatalog(sampleCatalog);
    storageMocks.getItem.mockImplementation(async (key) => {
      if (key === CATALOG_KEY) throw new Error('primary unreadable');
      return store.get(key) ?? null;
    });
    await loadCatalogDetailed();
    clearCatalogWriteProtection();
    storageMocks.getItem.mockImplementation(async (key) => store.get(key) ?? null);
    await saveCatalog(otherCatalog);
    expect(parseCatalog(store.get(CATALOG_KEY))).toEqual(otherCatalog);
    expect(store.get(CATALOG_KEY)).toBe(store.get(CATALOG_BACKUP_KEY));
  });

  it('refuses to save a payload above the size ceiling without writing', async () => {
    const huge: Catalog = {
      files: [
        {
          id: 1,
          name: `${'x'.repeat(MAX_CATALOG_PAYLOAD_CHARS)}.pdf`,
          originalName: 'huge.pdf',
          subject: null,
          chapter: null,
          lesson: null,
          kind: null,
          size: 1,
          available: true,
        },
      ],
      nextId: 2,
    };
    const result = await saveCatalogDetailed(huge);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('size limit');
    expect(store.has(CATALOG_KEY)).toBe(false);
    expect(store.has(CATALOG_BACKUP_KEY)).toBe(false);
  });

  it('treats an over-size stored payload as corrupt on load', async () => {
    store.set(CATALOG_KEY, 'x'.repeat(MAX_CATALOG_PAYLOAD_CHARS + 1));
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));
    const loaded = await loadCatalogDetailed();
    expect(loaded.catalog).toEqual(sampleCatalog);
    expect(loaded.primaryCorrupt).toBe(true);
    expect(loaded.recoveredFromBackup).toBe(true);
  });
});

describe('quarantine history and pre-overwrite preservation', () => {
  it('archives an earlier distinct quarantined copy instead of destroying it', async () => {
    store.set(CATALOG_CORRUPT_KEY, 'first corrupt payload');
    store.set(CATALOG_KEY, 'second corrupt payload');
    store.set(CATALOG_BACKUP_KEY, serializeCatalog(sampleCatalog));
    const loaded = await loadCatalogDetailed();
    expect(loaded.primaryPreserved).toBe(true);
    expect(store.get(CATALOG_CORRUPT_KEY)).toBe('second corrupt payload');
    const archiveKeys = [...store.keys()].filter((key) =>
      key.startsWith(`${CATALOG_CORRUPT_KEY}.archive.`) && !key.endsWith('archiveIndex'),
    );
    expect(archiveKeys).toHaveLength(1);
    expect(store.get(archiveKeys[0] as string)).toBe('first corrupt payload');
  });

  it('preserves the divergent slot before any later save can overwrite it', async () => {
    const primaryText = tagged(sampleCatalog, 200);
    const backupText = tagged(otherCatalog, 200);
    store.set(CATALOG_KEY, primaryText);
    store.set(CATALOG_BACKUP_KEY, backupText);
    const loaded = await loadCatalogDetailed();
    expect(loaded.slotsDisagree).toBe(true);
    expect(loaded.divergentPreserved).toBe(true);
    expect(store.get(CATALOG_BACKUP_DIVERGENT_KEY)).toBe(backupText);
    expect(store.get(CATALOG_KEY)).toBe(primaryText);
    expect(store.get(CATALOG_BACKUP_KEY)).toBe(backupText);
  });

  it('blocks saves when the divergent slot cannot be preserved until explicitly cleared', async () => {
    store.set(CATALOG_KEY, tagged(sampleCatalog, 200));
    store.set(CATALOG_BACKUP_KEY, tagged(otherCatalog, 200));
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (key === CATALOG_BACKUP_DIVERGENT_KEY) throw new Error('quarantine full');
      store.set(key, value);
    });
    const loaded = await loadCatalogDetailed();
    expect(loaded.divergentPreserved).toBe(false);
    await expect(saveCatalog(sampleCatalog)).rejects.toThrow('divergent catalog slot');
    expect(store.get(CATALOG_BACKUP_KEY)).toBe(tagged(otherCatalog, 200));

    clearCatalogWriteProtection();
    storageMocks.setItem.mockImplementation(async (key, value) => {
      store.set(key, value);
    });
    await expect(saveCatalog(sampleCatalog)).resolves.toBeUndefined();
  });

  it('preserves the raw pre-repair payload before later saves rewrite the repaired form', async () => {
    const rawWithDropped = JSON.stringify({
      files: [...sampleCatalog.files, { id: 0, name: '' }],
      nextId: 4,
    });
    store.set(CATALOG_KEY, rawWithDropped);
    const loaded = await loadCatalogDetailed();
    expect(loaded.repaired).toBe(true);
    expect(loaded.repairedPreserved).toBe(true);
    expect(store.get(CATALOG_REPAIRED_KEY)).toBe(rawWithDropped);
  });

  it('refuses a save above the write ceiling while still loading legacy larger payloads', async () => {
    expect(MAX_CATALOG_WRITE_CHARS).toBeLessThan(MAX_CATALOG_PAYLOAD_CHARS);
    const files = Array.from({ length: 400 }, (_, i) => ({
      id: i + 1,
      name: `file-${i + 1}.pdf`,
      originalName: `file-${i + 1}.pdf`,
      subject: null,
      chapter: null,
      lesson: null,
      kind: null,
      size: 1,
      available: true,
      note: `${i}-${'n'.repeat(4090)}`,
    }));
    const oversizedForWrite: Catalog = { files, nextId: 401 };
    const result = await saveCatalogDetailed(oversizedForWrite);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('size limit');
    expect(store.has(CATALOG_KEY)).toBe(false);
  });
});
