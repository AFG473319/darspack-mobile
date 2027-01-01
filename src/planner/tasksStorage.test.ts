import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMocks = vi.hoisted(() => ({
  getItem: vi.fn(async (_key: string): Promise<string | null> => null),
  setItem: vi.fn(async (_key: string, _value: string): Promise<void> => undefined),
  removeItem: vi.fn(async (_key: string): Promise<void> => undefined),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storageMocks }));

import { serializeTaskStore, type TaskStore } from './tasks';
import {
  TASKS_BACKUP_KEY,
  TASKS_CORRUPT_KEY,
  TASKS_DIVERGENT_KEY,
  TASKS_KEY,
  TASKS_REPAIRED_KEY,
  encodeTaskStorePayload,
  loadTaskStore,
  loadTaskStoreDetailed,
  saveTaskStore,
  saveTaskStoreDetailed,
} from './tasksStorage';

const store = new Map<string, string>();

const sampleStore: TaskStore = {
  tasks: [
    {
      id: 2,
      title: 'مرور فصل دوم',
      dueDate: '2026-01-05',
      plannedAt: null,
      done: false,
      createdAt: '2026-01-01T08:00:00.000Z',
    },
  ],
  nextId: 3,
};

const otherStore: TaskStore = {
  tasks: [...sampleStore.tasks, { ...sampleStore.tasks[0]!, id: 3, title: 'تمرین اضافه' }],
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

describe('loadTaskStoreDetailed', () => {
  it('reports a missing store as a legitimate empty store', async () => {
    const loaded = await loadTaskStoreDetailed();
    expect(loaded.status).toBe('missing');
    expect(loaded.store).toEqual({ tasks: [], nextId: 1 });
    expect(loaded.corrupt).toBe(false);
    expect(loaded.readFailed).toBe(false);
    expect(await loadTaskStore()).toEqual({ tasks: [], nextId: 1 });
  });

  it('loads legacy unchecksummed stored task data', async () => {
    store.set(TASKS_KEY, serializeTaskStore(sampleStore));
    const loaded = await loadTaskStoreDetailed();
    expect(loaded.status).toBe('ok');
    expect(loaded.store).toEqual(sampleStore);
    expect(loaded.source).toBe('primary');
  });

  it('recovers from the backup slot when the primary is corrupt and quarantines the corrupt copy', async () => {
    store.set(TASKS_KEY, 'not json {{');
    store.set(TASKS_BACKUP_KEY, encodeTaskStorePayload(sampleStore, 5));
    const loaded = await loadTaskStoreDetailed();
    expect(loaded.status).toBe('ok');
    expect(loaded.recoveredFromBackup).toBe(true);
    expect(loaded.store).toEqual(sampleStore);
    expect(store.get(TASKS_CORRUPT_KEY)).toBe('not json {{');

    await expect(saveTaskStore(loaded.store)).resolves.toBe(true);
    expect(await loadTaskStore()).toEqual(sampleStore);
  });

  it('rejects a checksummed payload whose contents were altered', async () => {
    const encoded = encodeTaskStorePayload(sampleStore, 7);
    const tampered = encoded.replace('مرور فصل دوم', 'عنوان دست‌کاری‌شده');
    store.set(TASKS_KEY, tampered);
    store.set(TASKS_BACKUP_KEY, encoded);
    const loaded = await loadTaskStoreDetailed();
    expect(loaded.status).toBe('ok');
    expect(loaded.primaryCorrupt).toBe(true);
    expect(loaded.store).toEqual(sampleStore);
  });

  it('reports corrupt when no slot is usable and read-failed when storage cannot be read', async () => {
    store.set(TASKS_KEY, '{"tasks": 42}');
    store.set(TASKS_BACKUP_KEY, 'bad');
    const corrupt = await loadTaskStoreDetailed();
    expect(corrupt.status).toBe('corrupt');
    expect(corrupt.corrupt).toBe(true);

    storageMocks.getItem.mockRejectedValue(new Error('storage unavailable'));
    const failed = await loadTaskStoreDetailed();
    expect(failed.status).toBe('read-failed');
    expect(failed.readFailed).toBe(true);
    expect(failed.error).toBe('storage unavailable');
    expect(await loadTaskStore()).toEqual({ tasks: [], nextId: 1 });
  });

  it('quarantines raw JSON of a repaired store whose malformed entries were dropped', async () => {
    const raw = JSON.stringify({
      tasks: [...sampleStore.tasks, { id: -1, title: '' }],
      nextId: 4,
    });
    store.set(TASKS_KEY, raw);
    const loaded = await loadTaskStoreDetailed();
    expect(loaded.repaired).toBe(true);
    expect(store.get(TASKS_REPAIRED_KEY)).toBe(raw);
  });

  it('preserves a divergent same-generation slot before later saves overwrite it', async () => {
    store.set(TASKS_KEY, encodeTaskStorePayload(sampleStore, 9));
    store.set(TASKS_BACKUP_KEY, encodeTaskStorePayload(otherStore, 9));
    const loaded = await loadTaskStoreDetailed();
    expect(loaded.slotsDisagree).toBe(true);
    expect(store.get(TASKS_DIVERGENT_KEY)).toBeDefined();
  });
});

describe('saveTaskStore', () => {
  it('writes both slots with a checksum and reports success', async () => {
    await expect(saveTaskStore(sampleStore)).resolves.toBe(true);
    expect(store.get(TASKS_KEY)).toBeDefined();
    expect(store.get(TASKS_BACKUP_KEY)).toBeDefined();
    expect(JSON.parse(store.get(TASKS_KEY) as string).tasks).toEqual(sampleStore.tasks);
    expect(await loadTaskStore()).toEqual(sampleStore);
  });

  it('returns false when only one slot can be written', async () => {
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (key === TASKS_KEY) throw new Error('disk full');
      store.set(key, value);
    });
    const result = await saveTaskStoreDetailed(sampleStore);
    expect(result.ok).toBe(false);
    expect(result.backupWritten).toBe(true);
    expect(result.error).toBe('disk full');
  });

  it('refuses to overwrite an unreadable slot', async () => {
    store.set(TASKS_KEY, 'original');
    storageMocks.getItem.mockImplementation(async (key) => {
      if (key === TASKS_KEY) throw new Error('cursor too big');
      return store.get(key) ?? null;
    });
    const result = await saveTaskStoreDetailed(sampleStore);
    expect(result.ok).toBe(false);
    expect(result.primaryWritten).toBe(false);
    expect(store.get(TASKS_KEY)).toBe('original');
  });

  it('refuses to overwrite a corrupt slot whose quarantine write fails', async () => {
    store.set(TASKS_KEY, 'corrupt-original');
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (key === TASKS_CORRUPT_KEY) throw new Error('disk full');
      store.set(key, value);
    });
    const result = await saveTaskStoreDetailed(sampleStore);
    expect(result.ok).toBe(false);
    expect(store.get(TASKS_KEY)).toBe('corrupt-original');
  });

  it('serializes overlapping saves so an older snapshot cannot overwrite a newer one', async () => {
    let releaseFirst!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstSeen = false;
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (!firstSeen) {
        firstSeen = true;
        await firstWrite;
      }
      store.set(key, value);
    });
    const newerStore: TaskStore = { tasks: [], nextId: 99 };
    const first = saveTaskStoreDetailed(sampleStore);
    const second = saveTaskStoreDetailed(newerStore);
    releaseFirst();
    await Promise.all([first, second]);
    expect((await loadTaskStore()).nextId).toBe(99);
  });
});
