/**
 * Coalescing, retrying persistence queue for per-chat saves and
 * deletes. Chat updates and deletes arrive fire-and-forget from the
 * UI; this queue coalesces per chat id, serializes writes (one batch
 * at a time, newest upsert wins, a later delete supersedes a pending
 * upsert and vice versa), and retries failed batches on a bounded
 * backoff schedule or on explicit flush so a transient storage error
 * does not silently discard chat edits or deletions.
 */
import type { AiChat } from './types';

export interface ChatPersistenceQueueOptions {
  save: (chat: AiChat) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  onFailure?: () => void;
  onIdle?: () => void;
  /** True while storage is blocked; queued items wait in memory. */
  isBlocked?: () => boolean;
  retryDelaysMs?: readonly number[];
}

export interface ChatPersistenceQueue {
  upsert(chat: AiChat): void;
  remove(id: string): void;
  flush(): Promise<boolean>;
  flushNow(): Promise<boolean>;
  hasPending(): boolean;
  dispose(): void;
}

export function createChatPersistenceQueue(options: ChatPersistenceQueueOptions): ChatPersistenceQueue {
  const delays = options.retryDelaysMs ?? [5_000, 15_000, 30_000, 60_000];
  const upserts = new Map<string, AiChat>();
  const deletes = new Set<string>();
  let disposed = false;
  let inFlight: Promise<boolean> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryIndex = 0;
  let idleNotified = true;

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = (): void => {
    if (disposed || retryTimer !== null || retryIndex >= delays.length) return;
    const delay = Math.max(0, delays[retryIndex] ?? 60_000);
    retryIndex += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void flush();
    }, delay);
  };

  const flush = (): Promise<boolean> => {
    if (disposed) return Promise.resolve(false);
    if (inFlight) return inFlight;
    const run = Promise.resolve().then(async (): Promise<boolean> => {
      for (;;) {
        if (disposed) return false;
        if (options.isBlocked?.() && (upserts.size > 0 || deletes.size > 0)) {
          scheduleRetry();
          idleNotified = false;
          options.onFailure?.();
          return false;
        }
        const deleteIds = [...deletes];
        const upsertItems = [...upserts.values()];
        if (deleteIds.length === 0 && upsertItems.length === 0) break;

        let passFailed = false;
        for (const id of deleteIds) {
          if (!deletes.has(id)) continue;
          deletes.delete(id);
          let ok = false;
          try {
            ok = await options.remove(id);
          } catch {
            ok = false;
          }
          if (!ok) {
            deletes.add(id);
            passFailed = true;
          }
          if (disposed) return false;
          if (passFailed) break;
        }
        if (!passFailed) {
          for (const chat of upsertItems) {
            const pending = upserts.get(chat.id);
            // Only remove the exact snapshot we attempted: a newer
            // upsert that arrived while saving stays pending.
            if (!pending || pending !== chat) continue;
            upserts.delete(chat.id);
            let ok = false;
            try {
              ok = await options.save(chat);
            } catch {
              ok = false;
            }
            if (!ok) {
              upserts.set(chat.id, chat);
              passFailed = true;
            }
            if (disposed) return false;
            if (passFailed) break;
          }
        }

        if (passFailed) {
          scheduleRetry();
          idleNotified = false;
          options.onFailure?.();
          return false;
        }
        // Otherwise loop immediately to drain anything that arrived
        // while this pass was in flight.
      }
      clearRetryTimer();
      retryIndex = 0;
      if (!idleNotified) {
        idleNotified = true;
        options.onIdle?.();
      }
      return true;
    });
    const tracked = run.finally(() => {
      inFlight = null;
    });
    inFlight = tracked;
    return tracked;
  };

  const kick = (): void => {
    idleNotified = false;
    void flush();
  };

  return {
    upsert(chat: AiChat): void {
      if (disposed) return;
      deletes.delete(chat.id);
      upserts.set(chat.id, chat);
      kick();
    },
    remove(id: string): void {
      if (disposed) return;
      upserts.delete(id);
      deletes.add(id);
      kick();
    },
    flush,
    flushNow(): Promise<boolean> {
      clearRetryTimer();
      return flush();
    },
    hasPending(): boolean {
      return upserts.size > 0 || deletes.size > 0;
    },
    dispose(): void {
      disposed = true;
      clearRetryTimer();
    },
  };
}
