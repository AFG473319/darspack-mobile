import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-file-system', () => ({
  Directory: class Directory {},
  File: class File {},
  FileMode: { ReadOnly: 0, WriteOnly: 1 },
  Paths: { document: { uri: 'file:///document' }, cache: { uri: 'file:///cache' } },
}));

vi.mock('expo-sharing', () => ({}));

import { IMPORT_CANCELLED, clampReadChars, raceWithCancellation } from './files';

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('raceWithCancellation', () => {
  it('resolves with the value when the token never fires', async () => {
    const token = { cancelled: false };
    await expect(raceWithCancellation(Promise.resolve(42), token)).resolves.toBe(42);
  });

  it('rejects with the cancelled marker as soon as the token fires', async () => {
    const token = { cancelled: false };
    const pending = deferred<number>();
    const raced = raceWithCancellation(pending.promise, token);
    token.cancelled = true;
    await expect(raced).rejects.toThrow(IMPORT_CANCELLED);
  });

  it('runs cleanup once the underlying work settles after a cancel', async () => {
    const token = { cancelled: false };
    const pending = deferred<number>();
    const cleanup = vi.fn();
    const raced = raceWithCancellation(pending.promise, token, cleanup);
    token.cancelled = true;
    await expect(raced).rejects.toThrow(IMPORT_CANCELLED);
    expect(cleanup).not.toHaveBeenCalled();
    pending.resolve(1);
    // Cleanup is chained off the settled promise; give the microtask
    // queue a turn to run it.
    await Promise.resolve();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('does not run cleanup when the work finishes before any cancel', async () => {
    const token = { cancelled: false };
    const cleanup = vi.fn();
    await expect(raceWithCancellation(Promise.resolve('ok'), token, cleanup)).resolves.toBe('ok');
    expect(cleanup).not.toHaveBeenCalled();
  });
});
