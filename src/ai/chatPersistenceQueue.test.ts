import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatPersistenceQueue } from './chatPersistenceQueue';
import type { AiChat } from './types';

function chat(id: string, title = 't'): AiChat {
  return { id, title, createdAt: 1, updatedAt: 2, tier: null, messages: [] };
}

describe('createChatPersistenceQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries failed chat saves until they succeed and calls onIdle', async () => {
    let attempts = 0;
    const saved: string[] = [];
    const onFailure = vi.fn();
    const onIdle = vi.fn();
    const queue = createChatPersistenceQueue({
      save: async (c) => {
        attempts += 1;
        if (attempts < 3) return false;
        saved.push(c.id);
        return true;
      },
      remove: async () => true,
      onFailure,
      onIdle,
      retryDelaysMs: [1000, 1000],
    });

    queue.upsert(chat('a'));
    await vi.advanceTimersByTimeAsync(0);
    expect(queue.hasPending()).toBe(true);
    expect(onFailure).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(queue.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(1000);
    expect(queue.hasPending()).toBe(false);
    expect(saved).toEqual(['a']);
    expect(onIdle).toHaveBeenCalledTimes(1);
    queue.dispose();
  });

  it('supersedes a pending upsert with a later delete for the same chat', async () => {
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = createChatPersistenceQueue({
      save: async (c) => {
        await gate;
        events.push(`save:${c.title}`);
        return true;
      },
      remove: async (id) => {
        events.push(`remove:${id}`);
        return true;
      },
    });

    queue.upsert(chat('a', 'old'));
    await vi.advanceTimersByTimeAsync(0);
    queue.upsert(chat('a', 'new'));
    queue.remove('a');
    release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(['save:old', 'remove:a']);
    expect(queue.hasPending()).toBe(false);
    queue.dispose();
  });

  it('holds queued changes while storage is blocked and flushes once unblocked', async () => {
    let blocked = true;
    const saved: string[] = [];
    const queue = createChatPersistenceQueue({
      save: async (c) => {
        saved.push(c.id);
        return true;
      },
      remove: async () => true,
      isBlocked: () => blocked,
      retryDelaysMs: [60_000],
    });

    queue.upsert(chat('x'));
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual([]);
    expect(queue.hasPending()).toBe(true);

    blocked = false;
    await expect(queue.flushNow()).resolves.toBe(true);
    expect(saved).toEqual(['x']);
    expect(queue.hasPending()).toBe(false);
    queue.dispose();
  });
});
