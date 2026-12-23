import { describe, expect, it } from 'vitest';
import {
  MAX_CACHED_MODELS,
  MODEL_CATALOG_FRESH_MS,
  catalogAgeLabel,
  createModelCatalogStore,
  isModelCatalogFresh,
  parseModelCatalog,
  type ModelCatalogStorage,
} from './modelCatalog';
import type { AiModelOption } from './types';

const MODELS: AiModelOption[] = [
  { id: 'a/one', label: 'One', detail: '128,000 توکن' },
  { id: 'b/two', label: 'Two' },
];

function fakeStorage(initial?: Record<string, string>) {
  const map = new Map(Object.entries(initial ?? {}));
  const storage: ModelCatalogStorage = {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value);
    },
    removeItem: async (key) => {
      map.delete(key);
    },
  };
  return { map, storage };
}

describe('parseModelCatalog', () => {
  it('round-trips a valid blob and drops malformed entries', () => {
    const text = JSON.stringify({
      fetchedAt: 42,
      models: [
        { id: 'a/one', label: 'One', detail: '128,000 توکن' },
        { id: 7 },
        { label: 'no id' },
        { id: 'b/two' },
      ],
    });
    expect(parseModelCatalog(text)).toEqual({
      fetchedAt: 42,
      models: [
        { id: 'a/one', label: 'One', detail: '128,000 توکن' },
        { id: 'b/two', label: 'b/two' },
      ],
    });
  });

  it('caps the number of cached models and rejects future timestamps as fresh', () => {
    const many = Array.from({ length: MAX_CACHED_MODELS + 10 }, (_v, i) => ({ id: `m${i}` }));
    const parsed = parseModelCatalog(JSON.stringify({ fetchedAt: 1000, models: many }));
    expect(parsed?.models).toHaveLength(MAX_CACHED_MODELS);
    expect(isModelCatalogFresh({ fetchedAt: 1000, models: [] }, 900)).toBe(false);
    expect(isModelCatalogFresh({ fetchedAt: 1000, models: [] }, 1000)).toBe(true);
  });

  it('reads garbage and empty lists as absent', () => {
    expect(parseModelCatalog(null)).toBeNull();
    expect(parseModelCatalog('not json')).toBeNull();
    expect(parseModelCatalog('{"fetchedAt":1,"models":[]}')).toBeNull();
    expect(parseModelCatalog('{"models":[{"id":"x"}]}')).toBeNull();
  });
});

describe('catalogAgeLabel', () => {
  const now = 1_700_000_000_000;
  it('describes recent and older entries in Persian', () => {
    expect(catalogAgeLabel(now, now)).toBe('هم‌اکنون');
    expect(catalogAgeLabel(now - 5 * 60000, now)).toBe('۵ دقیقه پیش');
    expect(catalogAgeLabel(now - 3 * 3600000, now)).toBe('۳ ساعت پیش');
    expect(catalogAgeLabel(now - 26 * 3600000, now)).toBe('۱ روز پیش');
    expect(catalogAgeLabel(now - 9 * 86400000, now)).toBe('۹ روز پیش');
  });
});

describe('model catalog store', () => {
  it('fetches once, then serves the fresh entry from memory without refetching', async () => {
    const { storage } = fakeStorage();
    let calls = 0;
    const store = createModelCatalogStore({
      storage,
      now: () => 1000,
      fetchModels: async () => {
        calls += 1;
        return MODELS;
      },
    });
    const first = await store.get('openrouter', 'k');
    const second = await store.get('openrouter', 'k');
    expect(calls).toBe(1);
    expect(first.fresh).toBe(true);
    expect(second.models.map((m) => m.id)).toEqual(['a/one', 'b/two']);
    expect(store.peek('openrouter')?.fetchedAt).toBe(1000);
  });

  it('serves a fresh persisted entry on a cold store without fetching', async () => {
    const { storage } = fakeStorage({
      'darspack.aiModels.google.v1': JSON.stringify({ fetchedAt: 900, models: MODELS }),
    });
    let calls = 0;
    const store = createModelCatalogStore({
      storage,
      now: () => 1000,
      fetchModels: async () => {
        calls += 1;
        return MODELS;
      },
    });
    const result = await store.get('google', 'k');
    expect(calls).toBe(0);
    expect(result.fetchedAt).toBe(900);
    expect(result.fresh).toBe(true);
  });

  it('refreshes a stale persisted entry and persists the new list', async () => {
    const { map, storage } = fakeStorage({
      'darspack.aiModels.openrouter.v1': JSON.stringify({ fetchedAt: 0, models: MODELS }),
    });
    const fresh: AiModelOption[] = [{ id: 'c/new', label: 'New' }];
    const store = createModelCatalogStore({
      storage,
      now: () => MODEL_CATALOG_FRESH_MS + 1,
      fetchModels: async () => fresh,
    });
    const result = await store.get('openrouter', null);
    expect(result.models.map((m) => m.id)).toEqual(['c/new']);
    expect(result.fresh).toBe(true);
    expect(JSON.parse(map.get('darspack.aiModels.openrouter.v1') ?? '{}').models[0].id).toBe('c/new');
  });

  it('returns the stale list when a refresh fails, and throws only with nothing cached', async () => {
    const { storage } = fakeStorage({
      'darspack.aiModels.openrouter.v1': JSON.stringify({ fetchedAt: 0, models: MODELS }),
    });
    const store = createModelCatalogStore({
      storage,
      now: () => MODEL_CATALOG_FRESH_MS + 1,
      fetchModels: async () => {
        throw new Error('offline');
      },
    });
    const stale = await store.get('openrouter', null);
    expect(stale.fresh).toBe(false);
    expect(stale.models).toHaveLength(2);
    await expect(store.get('google', 'k')).rejects.toThrow('offline');
  });

  it('shares one in-flight fetch between concurrent callers', async () => {
    const { storage } = fakeStorage();
    let calls = 0;
    const flight: { resolve: ((models: AiModelOption[]) => void) | null } = { resolve: null };
    const store = createModelCatalogStore({
      storage,
      now: () => 1000,
      fetchModels: () => {
        calls += 1;
        return new Promise<AiModelOption[]>((resolve) => {
          flight.resolve = resolve;
        });
      },
    });
    const a = store.get('openrouter', 'k');
    const b = store.get('openrouter', 'k');
    for (let i = 0; i < 20 && calls === 0; i += 1) await Promise.resolve();
    flight.resolve?.(MODELS);
    const [ra, rb] = await Promise.all([a, b]);
    expect(calls).toBe(1);
    expect(ra.models).toEqual(MODELS);
    expect(rb.models).toEqual(MODELS);
  });

  it('does not cache an empty provider response', async () => {
    const { map, storage } = fakeStorage();
    let calls = 0;
    const store = createModelCatalogStore({
      storage,
      now: () => 1000,
      fetchModels: async () => {
        calls += 1;
        return [];
      },
    });
    await store.get('openrouter', null);
    await store.get('openrouter', null);
    expect(calls).toBe(2);
    expect(map.size).toBe(0);
  });

  it('forceRefresh bypasses a fresh entry', async () => {
    const { storage } = fakeStorage();
    let calls = 0;
    const store = createModelCatalogStore({
      storage,
      now: () => 1000,
      fetchModels: async () => {
        calls += 1;
        return MODELS;
      },
    });
    await store.get('openrouter', 'k');
    await store.get('openrouter', 'k', { forceRefresh: true });
    expect(calls).toBe(2);
  });

  it('notifies subscribers when an entry is stored and when it is invalidated', async () => {
    const { storage } = fakeStorage();
    const store = createModelCatalogStore({
      storage,
      now: () => 1000,
      fetchModels: async () => MODELS,
    });
    const events: string[] = [];
    const unsubscribe = store.subscribe('openrouter', (change) => events.push(change));
    await store.get('openrouter', 'k');
    await store.invalidate('openrouter');
    unsubscribe();
    await store.get('openrouter', 'k');
    expect(events).toEqual(['stored', 'invalidated']);
  });

  it('invalidate clears memory and storage so the next get refetches', async () => {
    const { map, storage } = fakeStorage();
    let calls = 0;
    const store = createModelCatalogStore({
      storage,
      now: () => 1000,
      fetchModels: async () => {
        calls += 1;
        return MODELS;
      },
    });
    await store.get('openrouter', 'k');
    await store.invalidate('openrouter');
    expect(store.peek('openrouter')).toBeNull();
    expect(map.has('darspack.aiModels.openrouter.v1')).toBe(false);
    await store.get('openrouter', 'k');
    expect(calls).toBe(2);
  });
});
