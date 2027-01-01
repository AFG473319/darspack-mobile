import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMocks = vi.hoisted(() => ({
  getItem: vi.fn(async (_key: string): Promise<string | null> => null),
  setItem: vi.fn(async (_key: string, _value: string): Promise<void> => undefined),
  removeItem: vi.fn(async (_key: string): Promise<void> => undefined),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storageMocks }));

import { MAX_QUARANTINE_ARCHIVES, quarantineText, snapshotRawValues } from './storageQuarantine';

const store = new Map<string, string>();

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

describe('quarantineText', () => {
  it('stores a new payload and returns already for an identical copy', async () => {
    await expect(quarantineText('one', 'q')).resolves.toBe('written');
    await expect(quarantineText('one', 'q')).resolves.toBe('already');
    expect(store.get('q')).toBe('one');
  });

  it('archives prior distinct copies and prunes beyond the archive cap', async () => {
    for (let i = 0; i < MAX_QUARANTINE_ARCHIVES + 3; i += 1) {
      await expect(quarantineText(`payload-${i}`, 'q')).resolves.toBe('written');
    }
    expect(store.get('q')).toBe(`payload-${MAX_QUARANTINE_ARCHIVES + 2}`);
    const index = JSON.parse(store.get('q.archiveIndex') ?? '[]') as string[];
    expect(index).toHaveLength(MAX_QUARANTINE_ARCHIVES);
    const archives = [...store.keys()].filter((k) => k.startsWith('q.archive.'));
    expect(archives.length).toBeLessThanOrEqual(MAX_QUARANTINE_ARCHIVES + 1);
  });

  it('never overwrites the preserved key when archiving the old copy fails', async () => {
    store.set('q', 'old-preserved');
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (key !== 'q') throw new Error('disk full');
      store.set(key, value);
    });
    await expect(quarantineText('new-corrupt', 'q')).resolves.toBe('failed');
    expect(store.get('q')).toBe('old-preserved');
  });
});

describe('snapshotRawValues', () => {
  it('copies non-null values into unique keys without touching live slots', async () => {
    store.set('live', 'live-value');
    await expect(snapshotRawValues(['a', null, 'b'], 'snap')).resolves.toBe(true);
    expect(store.get('live')).toBe('live-value');
    const snapKeys = [...store.keys()].filter((k) => k.startsWith('snap.'));
    expect(snapKeys).toHaveLength(2);
  });

  it('reports false when a snapshot write fails', async () => {
    storageMocks.setItem.mockRejectedValue(new Error('full'));
    await expect(snapshotRawValues(['a'], 'snap')).resolves.toBe(false);
  });
});
