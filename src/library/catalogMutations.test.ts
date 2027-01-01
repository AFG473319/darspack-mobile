import { describe, expect, it, vi } from 'vitest';

import type { LibraryFile } from '../core/types';
import { appendCatalogFiles, type Catalog } from './catalog';
import { createCatalogStore } from './catalogMutations';

function makeFile(id: number, name: string): LibraryFile {
  return {
    id,
    name,
    originalName: name,
    storedName: `${id}-${name}`,
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    size: 1,
    available: true,
  };
}

function deferred(): { promise: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

function makeStore(initialCatalog: Catalog = { files: [], nextId: 1 }) {
  const saved: Catalog[] = [];
  const changes: Catalog[] = [];
  const errors: unknown[] = [];
  const store = createCatalogStore({
    initialCatalog,
    save: async (catalog) => {
      saved.push(catalog);
    },
    onChange: (catalog) => {
      changes.push(catalog);
    },
    onSaveError: (error) => {
      errors.push(error);
    },
  });
  return { store, saved, changes, errors };
}

describe('appendCatalogFiles', () => {
  it('advances nextId past every appended id', () => {
    const { catalog: next } = appendCatalogFiles({ files: [makeFile(1, 'a.pdf')], nextId: 2 }, [
      makeFile(4, 'b.pdf'),
    ]);
    expect(next.files.map((f) => f.id)).toEqual([1, 4]);
    expect(next.nextId).toBe(5);
  });
});

describe('createCatalogStore', () => {
  it('interleaved import flows reserve distinct ids and lose no records', async () => {
    const { store, saved } = makeStore();
    const gateA = deferred();
    const gateB = deferred();

    const flowA = (async () => {
      const id = store.reserveId();
      await gateA.promise;
      store.appendFiles([makeFile(id, 'a.pdf')]);
      return id;
    })();
    const flowB = (async () => {
      const id = store.reserveId();
      await gateB.promise;
      store.appendFiles([makeFile(id, 'b.pdf')]);
      return id;
    })();

    gateB.open();
    const reservedB = await flowB;
    gateA.open();
    const reservedA = await flowA;

    expect(reservedA).not.toBe(reservedB);
    expect([reservedA, reservedB].sort()).toEqual([1, 2]);
    const snapshot = store.getSnapshot();
    expect(snapshot.files.map((f) => f.id).sort((x, y) => x - y)).toEqual([1, 2]);
    expect(snapshot.nextId).toBe(3);
    await store.flush();
    expect(saved[saved.length - 1]).toEqual(snapshot);
  });

  it('a metadata edit made while an import is in flight survives its commit', async () => {
    const { store } = makeStore({ files: [makeFile(1, 'old.pdf')], nextId: 2 });
    const gate = deferred();
    const importing = (async () => {
      const id = store.reserveId();
      await gate.promise;
      store.appendFiles([makeFile(id, 'new.pdf')]);
    })();

    store.updateFile(1, (f) => ({ ...f, subject: 'ریاضی' }));
    gate.open();
    await importing;

    const snapshot = store.getSnapshot();
    expect(snapshot.files).toHaveLength(2);
    expect(snapshot.files.find((f) => f.id === 1)?.subject).toBe('ریاضی');
    expect(snapshot.files.some((f) => f.name === 'new.pdf')).toBe(true);
    expect(snapshot.nextId).toBe(3);
  });

  it('runs mutate tasks in order, each seeing the previous commit', async () => {
    const { store } = makeStore();
    const gate = deferred();
    const order: string[] = [];

    const first = store.mutate(async (current) => {
      order.push('first-start');
      await gate.promise;
      return {
        catalog: appendCatalogFiles(current, [makeFile(1, 'a.pdf')]).catalog,
        result: 'r1',
      };
    });
    const second = store.mutate(async (current) => {
      order.push(`second-files:${current.files.length}`);
      return {
        catalog: appendCatalogFiles(current, [makeFile(2, 'b.pdf')]).catalog,
        result: 'r2',
      };
    });

    await Promise.resolve();
    expect(order).toEqual(['first-start']);
    gate.open();
    await expect(first).resolves.toBe('r1');
    await expect(second).resolves.toBe('r2');
    expect(order).toEqual(['first-start', 'second-files:1']);
    expect(store.getSnapshot().files.map((f) => f.id)).toEqual([1, 2]);
  });

  it('a throwing mutate task applies nothing and does not block the queue', async () => {
    const { store } = makeStore();
    const failing = store.mutate(async () => {
      throw new Error('boom');
    });
    const succeeding = store.mutate(async (current) => ({
      catalog: appendCatalogFiles(current, [makeFile(1, 'a.pdf')]).catalog,
      result: 'ok',
    }));
    await expect(failing).rejects.toThrow('boom');
    await expect(succeeding).resolves.toBe('ok');
    expect(store.getSnapshot().files.map((f) => f.name)).toEqual(['a.pdf']);
    await store.flush();
  });

  it('burns reserved ids of a failed flow and never rewinds nextId on replace', () => {
    const { store } = makeStore();
    const reserved = store.reserveIds(3);
    expect(reserved.ids).toEqual([1, 2, 3]);
    expect(reserved.nextId).toBe(4);
    // The flow fails without committing any record: ids stay burned.
    expect(store.reserveId()).toBe(4);

    store.replace({ files: [], nextId: 2 });
    expect(store.getSnapshot().nextId).toBe(5);
  });

  it('drops a duplicate-id record handed back by a stale updater', () => {
    const { store } = makeStore({ files: [makeFile(1, 'a.pdf')], nextId: 2 });
    store.update((current) => ({
      files: [...current.files, makeFile(1, 'dup.pdf')],
      nextId: 1,
    }));
    const snapshot = store.getSnapshot();
    expect(snapshot.files.map((f) => f.name)).toEqual(['a.pdf']);
    expect(snapshot.nextId).toBe(2);
  });

  it('serializes saves and coalesces changes made during a save', async () => {
    const gate = deferred();
    const savedNames: string[][] = [];
    let active = 0;
    let maxActive = 0;
    const store = createCatalogStore({
      initialCatalog: { files: [], nextId: 1 },
      save: async (catalog) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        savedNames.push(catalog.files.map((f) => f.name));
        await gate.promise;
        active -= 1;
      },
    });

    store.update((c) => appendCatalogFiles(c, [makeFile(1, 'a.pdf')]).catalog);
    store.update((c) => appendCatalogFiles(c, [makeFile(2, 'b.pdf')]).catalog);
    store.update((c) => appendCatalogFiles(c, [makeFile(3, 'c.pdf')]).catalog);
    gate.open();
    await store.flush();

    expect(maxActive).toBe(1);
    expect(savedNames).toEqual([['a.pdf'], ['a.pdf', 'b.pdf', 'c.pdf']]);
  });

  it('reports a failed save, keeps the catalog, and retries on the next change', async () => {
    const saved: Catalog[] = [];
    const errors: unknown[] = [];
    let attempts = 0;
    const store = createCatalogStore({
      initialCatalog: { files: [], nextId: 1 },
      save: async (catalog) => {
        attempts += 1;
        if (attempts === 1) throw new Error('disk full');
        saved.push(catalog);
      },
      onSaveError: (error) => {
        errors.push(error);
      },
    });

    store.update((c) => appendCatalogFiles(c, [makeFile(1, 'a.pdf')]).catalog);
    await store.flush();
    expect(errors).toHaveLength(1);
    expect(store.getSnapshot().files.map((f) => f.name)).toEqual(['a.pdf']);

    store.update((c) => appendCatalogFiles(c, [makeFile(2, 'b.pdf')]).catalog);
    await store.flush();
    expect(saved[saved.length - 1]?.files.map((f) => f.name)).toEqual(['a.pdf', 'b.pdf']);
  });

  it('mirrors every applied catalog to onChange synchronously', () => {
    const { store, changes } = makeStore();
    const id = store.reserveId();
    store.update((c) => appendCatalogFiles(c, [makeFile(id, 'a.pdf')]).catalog);
    expect(changes.length).toBeGreaterThanOrEqual(2);
    expect(changes[changes.length - 1]).toBe(store.getSnapshot());
  });
});

describe('appendCatalogFiles', () => {
  it('skips ids already present and duplicates within the additions', () => {
    const catalog = { files: [makeFile(1, 'a.pdf')], nextId: 2 };
    const { catalog: next, added, skipped } = appendCatalogFiles(catalog, [
      makeFile(1, 'again.pdf'),
      makeFile(2, 'b.pdf'),
      makeFile(2, 'b-dup.pdf'),
    ]);
    expect(next.files.map((f) => f.name)).toEqual(['a.pdf', 'b.pdf']);
    expect(next.nextId).toBe(3);
    expect(added.map((f) => f.name)).toEqual(['b.pdf']);
    expect(skipped.map((f) => f.name)).toEqual(['again.pdf', 'b-dup.pdf']);
  });

  it('returns the input catalog when nothing is added', () => {
    const catalog = { files: [makeFile(1, 'a.pdf')], nextId: 2 };
    expect(appendCatalogFiles(catalog, [makeFile(1, 'again.pdf')]).catalog).toBe(catalog);
    expect(appendCatalogFiles(catalog, []).catalog).toBe(catalog);
  });
});

describe('createCatalogStore interleavings', () => {
  it('hash backfill computed from a snapshot applies to the latest catalog', async () => {
    const { store } = makeStore({
      files: [makeFile(1, 'a.pdf'), makeFile(2, 'b.pdf')],
      nextId: 3,
    });
    const gate = deferred();
    const backfill = (async () => {
      const missing = store.getSnapshot().files.filter((f) => !f.hash);
      await gate.promise;
      const hashes = new Map(missing.map((f) => [f.id, `hash-${f.id}`]));
      store.update((current) => ({
        ...current,
        files: current.files.map((f) =>
          hashes.has(f.id) ? { ...f, hash: hashes.get(f.id) } : f,
        ),
      }));
    })();

    // While the hashes are being computed, a new file lands and an
    // existing record is edited; neither may be lost or reverted.
    const landedId = store.reserveId();
    store.update((c) => appendCatalogFiles(c, [makeFile(landedId, 'c.pdf')]).catalog);
    store.update((current) => ({
      ...current,
      files: current.files.map((f) => (f.id === 2 ? { ...f, subject: 'ریاضی' } : f)),
    }));
    gate.open();
    await backfill;

    const snapshot = store.getSnapshot();
    expect(snapshot.files.map((f) => f.name)).toEqual(['a.pdf', 'b.pdf', 'c.pdf']);
    expect(snapshot.files.find((f) => f.id === 1)?.hash).toBe('hash-1');
    expect(snapshot.files.find((f) => f.id === 2)?.subject).toBe('ریاضی');
    expect(snapshot.files.find((f) => f.id === landedId)?.hash).toBeUndefined();
  });

  it('a sync metadata fill never overwrites a concurrent edit', async () => {
    const { store } = makeStore({ files: [makeFile(1, 'a.pdf')], nextId: 2 });
    const gate = deferred();
    const fill = (async () => {
      await gate.promise;
      store.update((current) => ({
        ...current,
        files: current.files.map((f) =>
          f.id === 1 && f.subject === null ? { ...f, subject: 'فیزیک' } : f,
        ),
      }));
    })();

    store.update((current) => ({
      ...current,
      files: current.files.map((f) => (f.id === 1 ? { ...f, subject: 'ریاضی' } : f)),
    }));
    gate.open();
    await fill;

    expect(store.getSnapshot().files[0]?.subject).toBe('ریاضی');
  });

  it('restore and sync flows reserving before their writes keep unique ids and a monotonic counter', async () => {
    const { store, changes } = makeStore({ files: [makeFile(1, 'old.pdf')], nextId: 2 });
    const restoreGate = deferred();
    const syncGate = deferred();

    const restoreFlow = (async () => {
      const id = store.reserveId();
      await restoreGate.promise;
      store.update((c) => appendCatalogFiles(c, [makeFile(id, 'restored.pdf')]).catalog);
    })();
    const syncFlow = (async () => {
      const id = store.reserveId();
      await syncGate.promise;
      store.update((c) => appendCatalogFiles(c, [makeFile(id, 'downloaded.pdf')]).catalog);
    })();

    syncGate.open();
    await syncFlow;
    restoreGate.open();
    await restoreFlow;

    const snapshot = store.getSnapshot();
    const ids = snapshot.files.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(snapshot.files.map((f) => f.name).sort()).toEqual([
      'downloaded.pdf',
      'old.pdf',
      'restored.pdf',
    ]);
    expect(snapshot.nextId).toBe(4);
    const counters = changes.map((c) => c.nextId);
    expect(counters).toEqual([...counters].sort((a, b) => a - b));
  });

  it('an updater returning the current catalog commits nothing', async () => {
    const { store, saved, changes } = makeStore();
    store.update((c) => appendCatalogFiles(c, [makeFile(1, 'a.pdf')]).catalog);
    await store.flush();
    const changeCount = changes.length;
    const savedCount = saved.length;

    store.update((c) => c);
    store.reserveIds(0);
    await store.flush();

    expect(changes).toHaveLength(changeCount);
    expect(saved).toHaveLength(savedCount);
  });

  it('replacing with the catalog already held commits and saves nothing', async () => {
    const { store, saved, changes } = makeStore({ files: [makeFile(1, 'a.pdf')], nextId: 2 });
    // Same catalog contents, fresh object identities.
    store.replace({ files: [makeFile(1, 'a.pdf')], nextId: 2 });
    await store.flush();
    expect(saved).toHaveLength(0);
    expect(changes).toHaveLength(0);
    expect(store.revision()).toBe(0);

    // A genuinely different replacement still commits and saves.
    store.replace({ files: [makeFile(1, 'a.pdf'), makeFile(2, 'b.pdf')], nextId: 3 });
    await store.flush();
    expect(store.getSnapshot().files).toHaveLength(2);
    expect(saved).toHaveLength(1);
  });

  it('a stale updater cannot roll nextId back below reserved ids', async () => {
    const { store } = makeStore({ files: [makeFile(1, 'a.pdf')], nextId: 2 });
    const stale = store.getSnapshot();
    store.reserveIds(3);
    store.update(() => ({ files: [...stale.files, makeFile(2, 'b.pdf')], nextId: stale.nextId }));
    const snapshot = store.getSnapshot();
    // The record lands, but the counter stays past every reserved id.
    expect(snapshot.files.map((f) => f.id)).toEqual([1, 2]);
    expect(snapshot.nextId).toBe(5);
    expect(store.reserveId()).toBe(5);
  });
});

describe('deferred save and pending retry accounting', () => {
  it('retryPendingSave does not report a deferred boot replacement as saved', async () => {
    const saved: Catalog[] = [];
    const store = createCatalogStore({
      initialCatalog: { files: [], nextId: 1 },
      save: async (catalog) => {
        saved.push(catalog);
      },
    });
    store.replace({ files: [makeFile(1, 'a.pdf')], nextId: 2 }, { persist: false });
    expect(store.isSavePending()).toBe(true);
    expect(await store.retryPendingSave()).toBe(false);
    expect(saved).toHaveLength(0);

    expect(await store.saveNow()).toBe(true);
    expect(saved).toHaveLength(1);
    expect(store.isSavePending()).toBe(false);
  });

  it('an explicit persisting replace of identical contents still saves a deferred catalog', async () => {
    const saved: Catalog[] = [];
    const store = createCatalogStore({
      initialCatalog: { files: [], nextId: 1 },
      save: async (catalog) => {
        saved.push(catalog);
      },
    });
    const deferredCatalog = { files: [makeFile(1, 'a.pdf')], nextId: 2 };
    store.replace(deferredCatalog, { persist: false });
    store.replace(store.getSnapshot(), { persist: true });
    await store.flush();
    expect(saved).toHaveLength(1);
  });

  it('retryPendingSave retries a failed save without needing a new commit', async () => {
    let fail = true;
    const saved: Catalog[] = [];
    const store = createCatalogStore({
      initialCatalog: { files: [], nextId: 1 },
      save: async (catalog) => {
        if (fail) throw new Error('disk full');
        saved.push(catalog);
      },
    });
    store.update((c) => ({ ...c, nextId: c.nextId + 1 }));
    await expect(store.flush()).rejects.toThrow('disk full');
    fail = false;
    expect(await store.retryPendingSave()).toBe(true);
    expect(store.isSavePending()).toBe(false);
  });
});
