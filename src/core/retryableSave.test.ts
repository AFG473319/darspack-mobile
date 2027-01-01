import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRetryableSave } from './retryableSave';

describe('createRetryableSave', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries a failed write automatically and reports recovery', async () => {
    const results = [false, false, true];
    const written: number[] = [];
    const onFailure = vi.fn();
    const onRecovered = vi.fn();
    const saver = createRetryableSave<number>({
      write: async (value) => {
        written.push(value);
        return results.shift() ?? true;
      },
      onFailure,
      onRecovered,
      retryDelaysMs: [1000, 2000],
    });

    saver.submit(7);
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.hasUnsaved()).toBe(true);
    expect(onFailure).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(saver.hasUnsaved()).toBe(true);
    expect(onFailure).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(2000);
    expect(saver.hasUnsaved()).toBe(false);
    expect(written).toEqual([7, 7, 7]);
    expect(onRecovered).toHaveBeenCalledTimes(1);
    saver.dispose();
  });

  it('coalesces submissions during an in-flight write and writes only the latest next', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const written: number[] = [];
    const saver = createRetryableSave<number>({
      write: async (value) => {
        if (written.length === 0) await gate;
        written.push(value);
        return true;
      },
    });

    saver.submit(1);
    await vi.advanceTimersByTimeAsync(0);
    saver.submit(2);
    saver.submit(3);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(written).toEqual([1, 3]);
    expect(saver.hasUnsaved()).toBe(false);
    saver.dispose();
  });

  it('retryNow writes immediately without waiting for the backoff timer', async () => {
    let fail = true;
    const written: number[] = [];
    const saver = createRetryableSave<number>({
      write: async (value) => {
        if (fail) return false;
        written.push(value);
        return true;
      },
      retryDelaysMs: [60_000],
    });
    saver.submit(42);
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.hasUnsaved()).toBe(true);

    fail = false;
    await expect(saver.retryNow()).resolves.toBe(true);
    expect(written).toEqual([42]);
    expect(saver.hasUnsaved()).toBe(false);
    saver.dispose();
  });

  it('treats a throwing writer as a failed save and retries it later', async () => {
    let calls = 0;
    const saver = createRetryableSave<number>({
      write: async () => {
        calls += 1;
        if (calls === 1) throw new Error('boom');
        return true;
      },
      retryDelaysMs: [500],
    });
    saver.submit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.hasUnsaved()).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toBe(2);
    expect(saver.hasUnsaved()).toBe(false);
    saver.dispose();
  });
});
