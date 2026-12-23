/**
 * React binding for the shared model catalog (see ai/modelCatalog):
 * shows the cached list instantly when one exists, refreshes it in
 * the background once it is stale, and only blocks on the network
 * when nothing is cached yet. `getKey` is kept in a ref so callers
 * can pass a fresh closure (e.g. one preferring a just-typed draft
 * key) without retriggering loads on every render.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getModelCatalog,
  peekModelCatalog,
  subscribeModelCatalog,
  type ModelCatalogEntry,
} from '../ai/modelCatalog';
import type { AiProviderId } from '../ai/types';

export interface ModelCatalogState {
  models: ModelCatalogEntry['models'] | null;
  fetchedAt: number | null;
  /** True while the first (uncached) load is running. */
  loading: boolean;
  /** True while a background/forced refresh runs with a list on screen. */
  refreshing: boolean;
  error: string | null;
  refresh: () => void;
}

export function useModelCatalog(
  provider: AiProviderId,
  getKey: () => Promise<string | null>,
  enabled: boolean = true,
): ModelCatalogState {
  const getKeyRef = useRef(getKey);
  getKeyRef.current = getKey;
  const aliveRef = useRef(true);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const cancelled = useCallback(() => !aliveRef.current || !enabledRef.current, []);
  useEffect(() => () => {
    aliveRef.current = false;
  }, []);

  const [entry, setEntry] = useState<ModelCatalogEntry | null>(() => peekModelCatalog(provider));
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (forceRefresh: boolean): Promise<void> => {
      if (cancelled()) return;
      setError(null);
      if (forceRefresh || peekModelCatalog(provider)) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const apiKey = await getKeyRef.current();
        const result = await getModelCatalog(provider, apiKey, { forceRefresh });
        if (cancelled()) return;
        setEntry({ fetchedAt: result.fetchedAt, models: result.models });
        if (!result.fresh) {
          setError('به‌روزرسانی فهرست مدل‌ها ناموفق بود؛ فهرست قبلی نشان داده می‌شود.');
        }
      } catch (e) {
        if (cancelled()) return;
        setError(e instanceof Error ? e.message : 'دریافت فهرست مدل‌ها ناموفق بود.');
      } finally {
        if (!cancelled()) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [provider, cancelled],
  );

  useEffect(() => {
    const cached = peekModelCatalog(provider);
    setEntry(cached);
    setError(null);
    if (!enabled) {
      setLoading(false);
      setRefreshing(false);
      return undefined;
    }
    void load(false);
    return undefined;
  }, [provider, load, enabled]);

  // Stay in sync with other consumers of the shared cache: adopt a
  // list another picker just fetched, and reload from scratch when
  // the cache is invalidated (e.g. the provider key changed).
  useEffect(() => {
    if (!enabled) return undefined;
    return subscribeModelCatalog(provider, (change) => {
      if (change === 'stored') {
        const peeked = peekModelCatalog(provider);
        if (peeked) setEntry(peeked);
        return;
      }
      setEntry(null);
      setError(null);
      void load(false);
    });
  }, [provider, load, enabled]);

  const refresh = useCallback(() => {
    void load(true);
  }, [load]);

  return {
    models: entry?.models ?? null,
    fetchedAt: entry?.fetchedAt ?? null,
    loading,
    refreshing,
    error,
    refresh,
  };
}
