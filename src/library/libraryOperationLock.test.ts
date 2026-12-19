import { afterEach, describe, expect, it } from 'vitest';

import {
  acquireLibraryOperation,
  activeLibraryOperationKind,
  activeLibraryOperationToken,
  cancelLibraryOperation,
  isLibraryOperationActive,
  releaseLibraryOperation,
  type LibraryOperationHandle,
} from './libraryOperationLock';

const held: LibraryOperationHandle[] = [];

function acquire(kind: Parameters<typeof acquireLibraryOperation>[0]) {
  const handle = acquireLibraryOperation(kind);
  if (handle) held.push(handle);
  return handle;
}

afterEach(() => {
  while (held.length > 0) held.pop()?.release();
  // A leaked hold must not poison later cases.
  const leaked = activeLibraryOperationToken();
  if (leaked) leaked.cancelled = true;
});

describe('library operation registry', () => {
  it('admits one operation and reports it by kind', () => {
    const handle = acquire('import');
    expect(handle).not.toBeNull();
    expect(handle?.kind).toBe('import');
    expect(handle?.token).toEqual({ cancelled: false });
    expect(handle?.isActive()).toBe(true);
    expect(isLibraryOperationActive()).toBe(true);
    expect(isLibraryOperationActive('import')).toBe(true);
    expect(isLibraryOperationActive('sync')).toBe(false);
    expect(activeLibraryOperationKind()).toBe('import');
    expect(activeLibraryOperationToken()).toBe(handle?.token);
  });

  it('refuses every second operation without displacing the first', () => {
    const first = acquire('sync');
    for (const kind of ['migration', 'import', 'backup-restore', 'backup-export', 'ai'] as const) {
      expect(acquireLibraryOperation(kind)).toBeNull();
    }
    expect(first?.isActive()).toBe(true);
    expect(activeLibraryOperationKind()).toBe('sync');
    expect(first?.token.cancelled).toBe(false);
  });

  it('release frees the registry for the next operation', () => {
    const first = acquire('backup-restore');
    first?.release();
    expect(first?.isActive()).toBe(false);
    expect(isLibraryOperationActive()).toBe(false);
    expect(activeLibraryOperationKind()).toBeNull();
    expect(activeLibraryOperationToken()).toBeNull();

    // Releasing again is a harmless no-op.
    first?.release();
    releaseLibraryOperation(first);
    expect(isLibraryOperationActive()).toBe(false);

    const second = acquire('backup-export');
    expect(second).not.toBeNull();
    expect(second?.isActive()).toBe(true);
  });

  it('a stale handle cannot release a newer operation', () => {
    const first = acquire('import');
    first?.release();
    const second = acquire('sync');
    first?.release();
    releaseLibraryOperation(first);
    expect(second?.isActive()).toBe(true);
    expect(activeLibraryOperationKind()).toBe('sync');
  });

  it('cancel flags the running token but keeps the hold until release', () => {
    const handle = acquire('sync');
    expect(cancelLibraryOperation()).toBe(true);
    expect(handle?.token.cancelled).toBe(true);
    expect(handle?.isActive()).toBe(true);
    // No new operation may start into the unwinding gap.
    expect(acquireLibraryOperation('migration')).toBeNull();
    handle?.release();
    expect(isLibraryOperationActive()).toBe(false);
    expect(cancelLibraryOperation()).toBe(false);
  });

  it('cancel by kind leaves a different running operation alone', () => {
    const handle = acquire('backup-restore');
    expect(cancelLibraryOperation('sync')).toBe(false);
    expect(handle?.token.cancelled).toBe(false);
    expect(cancelLibraryOperation('backup-restore')).toBe(true);
    expect(handle?.token.cancelled).toBe(true);
  });

  it('releaseLibraryOperation accepts null and undefined', () => {
    expect(() => releaseLibraryOperation(null)).not.toThrow();
    expect(() => releaseLibraryOperation(undefined)).not.toThrow();
    expect(isLibraryOperationActive()).toBe(false);
  });
});
