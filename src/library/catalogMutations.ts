/**
 * Catalog coordination (هماهنگی تغییرات فهرست) — one owner for the
 * in-memory catalog so concurrent work cannot lose edits.
 *
 * Imports, backup restores, sync fills and assistant tool edits all
 * await slow I/O between reading the catalog and writing records
 * back. Snapshotting `files`/`nextId` before an await and persisting
 * the snapshot afterwards drops whatever landed meanwhile and can
 * reuse ids. This module replaces that pattern:
 *
 * - Commits are short and synchronous. `update`/`mutateFiles`/
 *   `updateFile`/`appendFiles` run their updater against the latest
 *   committed catalog and swap it in the same synchronous step, so
 *   two commits can never interleave halfway. Long I/O stays outside
 *   the commit step: await first, then commit a change derived from
 *   the catalog passed to the updater — never from a snapshot
 *   captured before the await.
 * - Ids are reserved with `reserveIds`/`reserveId` immediately
 *   before the async work that uses them (a stored name is derived
 *   from the id). The reservation commits synchronously, advancing
 *   `nextId` past every handed-out id before any other job can
 *   reserve, so ids are never duplicated or rolled back. Reserved
 *   ids stay spent when their work fails; gaps in the sequence are
 *   safe.
 * - Every commit is normalized: malformed records dropped,
 *   duplicate ids dropped (first record wins), duplicate stored
 *   names regenerated, and `nextId` never decreases — a catalog
 *   built from an older snapshot cannot rewind the counter or drop
 *   records a concurrent commit added.
 * - Async read-modify-write sequences that must not interleave with
 *   other catalog work run through `mutate` (catalog-aware) or
 *   `enqueue` (general jobs), one at a time in call order. A
 *   rejected job applies nothing and does not block the jobs behind
 *   it.
 * - Persistence is handed off serialized and coalesced: at most one
 *   save runs at a time, changes made during a save collapse into a
 *   single follow-up save of the newest catalog, and a failed save
 *   is reported through `onSaveError`, stays pending, and is
 *   retried with the newest catalog on the next commit, on
 *   `retryPendingSave`, or by `flush` (which rejects when the
 *   retry still fails). `saveNow` forces a save of the current
 *   catalog even when nothing changed. `onChange` and subscribers
 *   receive each committed snapshot synchronously, in commit order.
 */
import type { LibraryFile } from '../core/types';
import {
  appendCatalogFiles,
  normalizeCatalog,
  reserveCatalogIds,
  serializeCatalog,
  type Catalog,
} from './catalog';

export type CatalogListener = (catalog: Catalog, revision: number) => void;

export interface CatalogStoreOptions {
  initialCatalog: Catalog;
  /** Persist one catalog snapshot; calls never overlap. */
  save: (catalog: Catalog) => Promise<void>;
  /**
   * Called synchronously with each applied catalog, in commit order.
   * Must not throw; use `subscribe` for observers that may fail.
   */
  onChange?: (catalog: Catalog) => void;
  /** Called when a save fails; the catalog stays current in memory. */
  onSaveError?: (error: unknown) => void;
}

export interface ReservedIds {
  ids: number[];
  firstId: number;
  nextId: number;
}

export interface AppendOutcome {
  catalog: Catalog;
  added: LibraryFile[];
  /** Records skipped because their id was already present. */
  skipped: LibraryFile[];
}

export interface CatalogMutationResult<T> {
  catalog: Catalog;
  result: T;
}

export interface CatalogStore {
  /** Latest committed catalog. Treat the snapshot as read-only. */
  getSnapshot: () => Catalog;
  /** Number of commits applied so far (the initial catalog is revision 0). */
  revision: () => number;
  /** Observe commits in order; returns an unsubscribe function. */
  subscribe: (listener: CatalogListener) => () => void;
  /**
   * Replace the catalog wholesale (initial load, restore). `nextId`
   * is still clamped upward so a stored counter can never make a
   * later reservation reuse an id this session already handed out.
   * With `persist: false` the replacement is committed without
   * scheduling a save (the deferred catalog is saved by the next
   * persisting commit or by `saveNow`).
   */
  replace: (catalog: Catalog, options?: { persist?: boolean }) => Catalog;
  /**
   * Apply `updater` to the latest committed catalog synchronously
   * and commit the result. The updater runs exactly once, at commit
   * time, and must derive its result from its argument. Returning
   * the current catalog is a no-op.
   */
  update: (updater: (current: Catalog) => Catalog) => Catalog;
  /**
   * Map the latest file list and commit the result. The mapper runs
   * exactly once, synchronously, against the latest records;
   * returning the input list unchanged is a no-op.
   */
  mutateFiles: (mapper: (files: readonly LibraryFile[]) => readonly LibraryFile[]) => Catalog;
  /** Update one record by id against the latest catalog. */
  updateFile: (
    id: number,
    updater: (file: LibraryFile) => LibraryFile,
  ) => LibraryFile | undefined;
  /**
   * Append records with not-yet-present ids. Existing records are
   * never overwritten; skipped records are reported in the outcome.
   */
  appendFiles: (files: readonly LibraryFile[]) => AppendOutcome;
  /**
   * Allocate `count` ids right now and commit the advanced counter
   * before returning. Call immediately before awaiting work that
   * uses the ids. A count below 1 allocates nothing.
   */
  reserveIds: (count: number) => ReservedIds;
  /** Allocate one id right now; the counter advances immediately. */
  reserveId: () => number;
  /**
   * Run `task` after every previously queued job, handing it the
   * catalog current at that moment. The catalog it returns is
   * committed (normalized, counter never rewound) and its `result`
   * resolves the returned promise. A throwing task applies nothing
   * and does not stop the jobs queued behind it.
   */
  mutate: <T>(task: (current: Catalog) => Promise<CatalogMutationResult<T>>) => Promise<T>;
  /**
   * Run `job` after all previously queued jobs settle, in order. A
   * rejected job does not block later jobs. Jobs must not enqueue
   * themselves (that would wait on their own completion).
   */
  enqueue: <T>(job: () => Promise<T>) => Promise<T>;
  /**
   * Resolve once queued jobs have run and the latest catalog has
   * been saved. A failed save is retried once with the newest
   * catalog; if it still fails, `flush` rejects with the save error
   * and the catalog stays pending (see `isSavePending`).
   */
  flush: () => Promise<void>;
  /**
   * Save the current catalog now, even when nothing changed since
   * the last successful save (or the last commit deferred its
   * save). Resolves true only when the saved catalog is current.
   */
  saveNow: () => Promise<boolean>;
  /**
   * Retry a failed save with the newest catalog, without requiring
   * a new commit. Resolves false when the catalog is still unsaved.
   * Commits that deferred their save are not retried here.
   */
  retryPendingSave: () => Promise<boolean>;
  /** True when the latest committed catalog is not yet saved (in flight, failed, or deferred). */
  isSavePending: () => boolean;
}

export function createCatalogStore(options: CatalogStoreOptions): CatalogStore {
  let current = normalizeCatalog(options.initialCatalog);
  let revision = 0;
  const listeners = new Set<CatalogListener>();
  let tail: Promise<void> = Promise.resolve();
  let activeJobs = 0;
  let saveChain: Promise<void> = Promise.resolve();
  let saveInFlight = false;
  let saveDirty = false;
  // The newest catalog has not been saved after a failed attempt;
  // `flush`/`retryPendingSave` retry it. `saveDeferred` marks a
  // commit made with `persist: false`, which retries must not save.
  let saveFailedPending = false;
  let saveDeferred = false;
  let lastSaveError: unknown = null;

  const pumpSaves = async (): Promise<void> => {
    while (saveDirty) {
      saveDirty = false;
      const snapshot = current;
      try {
        await options.save(snapshot);
        if (current === snapshot) {
          saveFailedPending = false;
          saveDeferred = false;
          lastSaveError = null;
        }
      } catch (error) {
        // Retrying the same snapshot here would only spin. Stop until
        // the next committed change or an explicit retry — unless a
        // newer catalog arrived while this save ran, which the loop
        // saves next.
        if (current === snapshot) {
          saveDirty = false;
          saveFailedPending = true;
          saveDeferred = false;
          lastSaveError = error;
        }
        try {
          options.onSaveError?.(error);
        } catch {
          // Error reporting must never break the save pump.
        }
      }
    }
    saveInFlight = false;
  };

  const scheduleSave = (): void => {
    saveDirty = true;
    if (!saveInFlight) {
      saveInFlight = true;
      saveChain = pumpSaves();
    }
  };

  const saveNow = async (): Promise<boolean> => {
    while (saveInFlight) await saveChain;
    if (!saveDirty) scheduleSave();
    await saveChain;
    return !saveFailedPending && !saveDirty && !saveDeferred;
  };

  const retryPendingSave = async (): Promise<boolean> => {
    while (saveInFlight) await saveChain;
    if (saveFailedPending && !saveDirty) {
      scheduleSave();
      await saveChain;
    }
    return !saveFailedPending && !saveDirty && !saveDeferred;
  };

  const apply = (next: Catalog, persist = true): Catalog => {
    if (next === current) return current;
    // The store's counter is the floor: a proposed catalog built
    // from an older snapshot can never roll `nextId` back.
    current = normalizeCatalog(next, current.nextId);
    revision += 1;
    const rev = revision;
    options.onChange?.(current);
    for (const listener of [...listeners]) {
      try {
        listener(current, rev);
      } catch {
        // One broken observer must not stop the rest or the commit.
      }
    }
    if (persist) {
      saveDeferred = false;
      scheduleSave();
    } else {
      saveDeferred = true;
    }
    return current;
  };

  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    activeJobs += 1;
    const run = tail.then(() => job());
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    void run.then(
      () => {
        activeJobs -= 1;
      },
      () => {
        activeJobs -= 1;
      },
    );
    return run;
  };

  const store: CatalogStore = {
    getSnapshot: () => current,
    revision: () => revision,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    replace: (catalog, replaceOptions) => {
      // Replacing with the catalog already held (the usual startup
      // path, where reconciliation changed nothing) commits
      // nothing: no revision bump and no rewrite of both stored
      // slots with identical contents. Identical canonical file
      // references are an exact equality check without full
      // serialization.
      if (
        catalog.nextId >= current.nextId &&
        catalog.files.length === current.files.length &&
        catalog.files.every((file, i) => file === current.files[i])
      ) {
        if (replaceOptions?.persist !== false && saveDeferred) scheduleSave();
        return current;
      }
      const next = normalizeCatalog(catalog, current.nextId);
      if (serializeCatalog(next) === serializeCatalog(current)) {
        if (replaceOptions?.persist !== false && saveDeferred) scheduleSave();
        return current;
      }
      return apply(next, replaceOptions?.persist !== false);
    },
    update: (updater) => apply(updater(current)),
    mutateFiles: (mapper) => {
      const mapped = mapper(current.files);
      if (mapped === current.files) return current;
      return apply({ ...current, files: [...mapped] });
    },
    updateFile: (id, updater) => {
      const existing = current.files.find((file) => file.id === id);
      if (!existing) return undefined;
      const updated = updater(existing);
      if (updated === existing) return existing;
      // Keep the record's identity: an updater may revise fields but
      // never move the change onto a different id.
      const applied: LibraryFile = { ...updated, id };
      store.mutateFiles((files) => files.map((file) => (file.id === id ? applied : file)));
      return applied;
    },
    appendFiles: (files) => {
      const outcome = appendCatalogFiles(current, files);
      apply(outcome.catalog);
      return { catalog: current, added: outcome.added, skipped: outcome.skipped };
    },
    reserveIds: (countValue) => {
      const count = Number.isFinite(countValue) ? Math.max(0, Math.trunc(countValue)) : 0;
      const firstId = current.nextId;
      if (count === 0) return { ids: [], firstId, nextId: firstId };
      const reserved = reserveCatalogIds(current, count);
      apply(reserved.catalog);
      return { ids: reserved.ids, firstId, nextId: current.nextId };
    },
    reserveId: () => store.reserveIds(1).ids[0] ?? current.nextId - 1,
    mutate: (task) =>
      enqueue(async () => {
        const outcome = await task(current);
        apply(outcome.catalog);
        return outcome.result;
      }),
    enqueue,
    flush: async () => {
      while (activeJobs > 0 || saveInFlight || saveDirty) {
        await Promise.all([tail, saveChain]);
      }
      if (saveFailedPending) {
        const saved = await retryPendingSave();
        if (!saved) throw lastSaveError ?? new Error('Failed to save the catalog.');
      }
    },
    saveNow,
    retryPendingSave,
    isSavePending: () => saveInFlight || saveDirty || saveFailedPending || saveDeferred,
  };
  return store;
}
