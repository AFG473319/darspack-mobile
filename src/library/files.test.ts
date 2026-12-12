import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-file-system', () => ({
  Directory: class Directory {},
  File: class File {},
  FileMode: { ReadOnly: 0, WriteOnly: 1 },
  Paths: { document: { uri: 'file:///document' }, cache: { uri: 'file:///cache' } },
}));

vi.mock('expo-sharing', () => ({}));

import {
  IMPORT_CANCELLED,
  clampReadChars,
  externalFileAt,
  raceWithCancellation,
  sanitizeRelativePath,
} from './files';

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

describe('sanitizeRelativePath', () => {
  it('accepts nested relative paths and drops dot/empty segments', () => {
    expect(sanitizeRelativePath('جزوه‌ها/ریاضی/فصل۱.pdf')).toEqual(['جزوه‌ها', 'ریاضی', 'فصل۱.pdf']);
    expect(sanitizeRelativePath('./a//b/')).toEqual(['a', 'b']);
    expect(sanitizeRelativePath('')).toEqual([]);
    expect(sanitizeRelativePath('a\\b')).toEqual(['a', 'b']);
  });

  it('rejects escapes', () => {
    expect(sanitizeRelativePath('../x')).toBeNull();
    expect(sanitizeRelativePath('a/../../x')).toBeNull();
    expect(sanitizeRelativePath('a\0b')).toBeNull();
  });
});

describe('externalFileAt', () => {
  it('rejects the root itself and escaping paths', () => {
    expect(externalFileAt('content://tree/root', '')).toBeNull();
    expect(externalFileAt('content://tree/root', '../secret')).toBeNull();
  });
});

describe('clampReadChars', () => {
  it('defaults and bounds the budget', () => {
    expect(clampReadChars(undefined)).toBe(16000);
    expect(clampReadChars(Number.NaN)).toBe(16000);
    expect(clampReadChars(10)).toBe(1000);
    expect(clampReadChars(999999)).toBe(32000);
    expect(clampReadChars(5000)).toBe(5000);
  });
});
