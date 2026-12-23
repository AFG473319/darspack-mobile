import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMocks = vi.hoisted(() => ({
  getItem: vi.fn(async (_key: string): Promise<string | null> => null),
  setItem: vi.fn(async (_key: string, _value: string): Promise<void> => undefined),
  removeItem: vi.fn(async (_key: string): Promise<void> => undefined),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storageMocks }));

import { serializeTaskStore, type TaskStore } from './tasks';
import {
  TASKS_KEY,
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
  it('reports a missing key as a legitimate empty store', async () => {
    const loaded = await loadTaskStoreDetailed();
    expect(loaded).toEqual({
      store: { tasks: [], nextId: 1 },
      status: 'missing',
      corrupt: false,
      readFailed: false,
      error: null,
    });
    expect(await loadTaskStore()).toEqual({ tasks: [], nextId: 1 });
  });

  it('loads a stored task store', async () => {
    store.set(TASKS_KEY, serializeTaskStore(sampleStore));
    const loaded = await loadTaskStoreDetailed();
    expect(loaded).toEqual({
      store: sampleStore,
      status: 'ok',
      corrupt: false,
      readFailed: false,
      error: null,
    });
  });

  it('reports corrupt JSON instead of a silent empty store', async () => {
    store.set(TASKS_KEY, 'not json {{');
    const loaded = await loadTaskStoreDetailed();
    expect(loaded).toEqual({
      store: { tasks: [], nextId: 1 },
      status: 'corrupt',
      corrupt: true,
      readFailed: false,
      error: null,
    });
    // The plain loader keeps its legacy empty-store result.
    expect(await loadTaskStore()).toEqual({ tasks: [], nextId: 1 });
  });

  it('reports a stored value with the wrong shape as corrupt', async () => {
    store.set(TASKS_KEY, '{"tasks": 42}');
    const loaded = await loadTaskStoreDetailed();
    expect(loaded.status).toBe('corrupt');
    expect(loaded.corrupt).toBe(true);
    expect(loaded.store).toEqual({ tasks: [], nextId: 1 });
  });

  it('reports a read failure instead of a silent empty store', async () => {
    storageMocks.getItem.mockRejectedValue(new Error('storage unavailable'));
    const loaded = await loadTaskStoreDetailed();
    expect(loaded).toEqual({
      store: { tasks: [], nextId: 1 },
      status: 'read-failed',
      corrupt: false,
      readFailed: true,
      error: 'storage unavailable',
    });
    expect(await loadTaskStore()).toEqual({ tasks: [], nextId: 1 });
  });
});

describe('saveTaskStore', () => {
  it('stores the task store and reports success', async () => {
    await expect(saveTaskStore(sampleStore)).resolves.toBe(true);
    expect(store.get(TASKS_KEY)).toBe(serializeTaskStore(sampleStore));
    expect(await loadTaskStore()).toEqual(sampleStore);
  });

  it('reports a failed write as false', async () => {
    storageMocks.setItem.mockRejectedValue(new Error('disk full'));
    await expect(saveTaskStore(sampleStore)).resolves.toBe(false);
    expect(store.has(TASKS_KEY)).toBe(false);
  });

  it('detailed save reports the write failure message', async () => {
    storageMocks.setItem.mockRejectedValue(new Error('disk full'));
    await expect(saveTaskStoreDetailed(sampleStore)).resolves.toEqual({
      ok: false,
      error: 'disk full',
    });
  });

  it('detailed save reports success', async () => {
    await expect(saveTaskStoreDetailed(sampleStore)).resolves.toEqual({ ok: true, error: null });
  });

  it('serializes overlapping saves so an older snapshot cannot overwrite a newer one', async () => {
    let releaseFirst!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const writes: string[] = [];
    storageMocks.setItem.mockImplementation(async (key, value) => {
      if (writes.length === 0) await firstWrite;
      writes.push(value);
      store.set(key, value);
    });
    const newerStore: TaskStore = { tasks: [], nextId: 99 };
    const first = saveTaskStoreDetailed(sampleStore);
    const second = saveTaskStoreDetailed(newerStore);
    releaseFirst();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { ok: true, error: null },
      { ok: true, error: null },
    ]);
    expect(writes).toEqual([serializeTaskStore(sampleStore), serializeTaskStore(newerStore)]);
    expect(store.get(TASKS_KEY)).toBe(serializeTaskStore(newerStore));
  });
});
