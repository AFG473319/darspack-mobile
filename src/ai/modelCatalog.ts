/**
 * Provider model-list cache (فهرست مدل‌های کش‌شده) — one shared,
 * on-device cache of the model ids each provider offers, so opening
 * a picker never waits on the network when a recent list is at hand.
 *
 * Layers, in the order they are consulted: the in-memory entry, the
 * persisted entry (AsyncStorage, survives app restarts), then the
 * network. A persisted entry is used as-is while it is fresh (see
 * MODEL_CATALOG_FRESH_MS); a stale entry is returned too, but only
 * after a refresh attempt — and if that refresh fails the stale list
 * is handed back instead of an error, so a picker still opens
 * offline. Concurrent requests for the same provider (two pickers
 * mounted at once, say) share a single in-flight fetch. Empty lists
 * are never cached: a provider that returned nothing gets asked
 * again next time.
 *
 * API keys are never stored here — only the public model ids, labels
 * and context sizes from the provider response.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { persianDigits } from '../core/normalize';
import { fetchProviderModels } from './providers';
import { cleanSingleLineField, type AiModelOption, type AiProviderId } from './types';

export const MODEL_CATALOG_FRESH_MS = 6 * 60 * 60 * 1000;
export const MAX_CACHED_MODELS = 2000;

const KEYS: Record<AiProviderId, string> = {
  openrouter: 'darspack.aiModels.openrouter.v1',
  google: 'darspack.aiModels.google.v1',
};

export interface ModelCatalogEntry {
  fetchedAt: number;
  models: readonly AiModelOption[];
}

export interface ModelCatalogResult extends ModelCatalogEntry {
  /** True when the entry is within the freshness window. */
  fresh: boolean;
}

export interface ModelCatalogStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export type FetchModelsFn = (provider: AiProviderId, apiKey: string | null) => Promise<AiModelOption[]>;

export interface ModelCatalogDeps {
  storage: ModelCatalogStorage;
  fetchModels: FetchModelsFn;
  freshMs?: number;
  now?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse a persisted catalog blob; anything malformed reads as absent. */
export function parseModelCatalog(text: string | null | undefined): ModelCatalogEntry | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.fetchedAt !== 'number' ||
    !Number.isFinite(parsed.fetchedAt) ||
    !Array.isArray(parsed.models)
  ) {
    return null;
  }
  const models: AiModelOption[] = [];
  for (const entry of parsed.models) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id) continue;
    const id = cleanSingleLineField(entry.id, 300);
    if (!id) continue;
    const label = typeof entry.label === 'string' ? cleanSingleLineField(entry.label, 200) : '';
    const detail = typeof entry.detail === 'string' ? cleanSingleLineField(entry.detail, 200) : '';
    models.push({
      id,
      label: label || id,
      ...(detail ? { detail } : {}),
    });
    if (models.length >= MAX_CACHED_MODELS) break;
  }
  if (models.length === 0) return null;
  return { fetchedAt: parsed.fetchedAt, models };
}

export function isModelCatalogFresh(entry: ModelCatalogEntry, now: number, freshMs: number = MODEL_CATALOG_FRESH_MS): boolean {
  const age = now - entry.fetchedAt;
  return age >= 0 && age < freshMs;
}

/** Short Persian age label for a cache entry («۲ ساعت پیش», «هم‌اکنون»). */
export function catalogAgeLabel(fetchedAt: number, now: number = Date.now()): string {
  const minutes = Math.floor((now - fetchedAt) / 60000);
  if (minutes < 1) return 'هم‌اکنون';
  if (minutes < 60) return `${persianDigits(String(minutes))} دقیقه پیش`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${persianDigits(String(hours))} ساعت پیش`;
  const days = Math.floor(hours / 24);
  if (days === 1) return '۱ روز پیش';
  return `${persianDigits(String(days))} روز پیش`;
}

/** Cache key for an in-flight fetch: the key itself is never stored. */
function keyFingerprint(apiKey: string | null): string {
  if (!apiKey) return 'nokey';
  let hash = 0;
  for (let i = 0; i < apiKey.length; i += 1) {
    hash = (hash * 31 + apiKey.charCodeAt(i)) | 0;
  }
  return `k${apiKey.length}-${(hash >>> 0).toString(36)}`;
}

export type ModelCatalogChange = 'stored' | 'invalidated';

export interface ModelCatalogStore {
  get(provider: AiProviderId, apiKey: string | null, opts?: { forceRefresh?: boolean }): Promise<ModelCatalogResult>;
  peek(provider: AiProviderId): ModelCatalogEntry | null;
  invalidate(provider: AiProviderId): Promise<void>;
  /** Observe cache writes/invalidations for one provider; returns an unsubscribe fn. */
  subscribe(provider: AiProviderId, listener: (change: ModelCatalogChange) => void): () => void;
}

export function createModelCatalogStore(deps: ModelCatalogDeps): ModelCatalogStore {
  const freshMs = deps.freshMs ?? MODEL_CATALOG_FRESH_MS;
  const now = deps.now ?? Date.now;
  const memory = new Map<AiProviderId, ModelCatalogEntry>();
  const persistedLoaded = new Set<AiProviderId>();
  const inFlight = new Map<string, Promise<ModelCatalogResult>>();
  const listeners = new Map<AiProviderId, Set<(change: ModelCatalogChange) => void>>();

  const notify = (provider: AiProviderId, change: ModelCatalogChange): void => {
    for (const listener of listeners.get(provider) ?? []) {
      try {
        listener(change);
      } catch {
        // A broken listener must not break the cache write.
      }
    }
  };

  const loadPersisted = async (provider: AiProviderId): Promise<ModelCatalogEntry | null> => {
    if (memory.has(provider)) return memory.get(provider) ?? null;
    if (persistedLoaded.has(provider)) return null;
    persistedLoaded.add(provider);
    try {
      const entry = parseModelCatalog(await deps.storage.getItem(KEYS[provider]));
      if (entry) memory.set(provider, entry);
      return entry;
    } catch {
      return null;
    }
  };

  const store = (provider: AiProviderId, entry: ModelCatalogEntry): void => {
    memory.set(provider, entry);
    notify(provider, 'stored');
    void deps.storage
      .setItem(KEYS[provider], JSON.stringify(entry))
      .catch(() => undefined);
  };

  const fetchAndStore = async (
    provider: AiProviderId,
    apiKey: string | null,
    stale: ModelCatalogEntry | null,
  ): Promise<ModelCatalogResult> => {
    try {
      const models = await deps.fetchModels(provider, apiKey);
      if (models.length === 0) {
        // Nothing to cache; a stale list (if any) stays the best answer.
        if (stale) return { ...stale, fresh: false };
        return { fetchedAt: now(), models, fresh: true };
      }
      const entry: ModelCatalogEntry = { fetchedAt: now(), models: models.slice(0, MAX_CACHED_MODELS) };
      store(provider, entry);
      return { ...entry, fresh: true };
    } catch (error) {
      if (stale) return { ...stale, fresh: false };
      throw error;
    }
  };

  const get: ModelCatalogStore['get'] = async (provider, apiKey, opts) => {
    const existing = memory.get(provider) ?? (await loadPersisted(provider));
    if (existing && !opts?.forceRefresh && isModelCatalogFresh(existing, now(), freshMs)) {
      return { ...existing, fresh: true };
    }
    const flightKey = `${provider}:${keyFingerprint(apiKey)}`;
    const pending = inFlight.get(flightKey);
    if (pending) return pending;
    const flight = fetchAndStore(provider, apiKey, existing).finally(() => {
      inFlight.delete(flightKey);
    });
    inFlight.set(flightKey, flight);
    return flight;
  };

  return {
    get,
    peek: (provider) => memory.get(provider) ?? null,
    invalidate: async (provider) => {
      memory.delete(provider);
      persistedLoaded.delete(provider);
      try {
        await deps.storage.removeItem(KEYS[provider]);
      } catch {
        // Best-effort: the in-memory entry is already gone.
      }
      notify(provider, 'invalidated');
    },
    subscribe: (provider, listener) => {
      let set = listeners.get(provider);
      if (!set) {
        set = new Set();
        listeners.set(provider, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
  };
}

const defaultStore = createModelCatalogStore({
  storage: {
    getItem: (key) => AsyncStorage.getItem(key),
    setItem: (key, value) => AsyncStorage.setItem(key, value),
    removeItem: (key) => AsyncStorage.removeItem(key),
  },
  fetchModels: fetchProviderModels,
});

export function getModelCatalog(
  provider: AiProviderId,
  apiKey: string | null,
  opts?: { forceRefresh?: boolean },
): Promise<ModelCatalogResult> {
  return defaultStore.get(provider, apiKey, opts);
}

export function peekModelCatalog(provider: AiProviderId): ModelCatalogEntry | null {
  return defaultStore.peek(provider);
}

export function invalidateModelCatalog(provider: AiProviderId): Promise<void> {
  return defaultStore.invalidate(provider);
}

export function subscribeModelCatalog(
  provider: AiProviderId,
  listener: (change: ModelCatalogChange) => void,
): () => void {
  return defaultStore.subscribe(provider, listener);
}
