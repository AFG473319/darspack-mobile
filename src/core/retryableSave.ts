/**
 * Coalescing writer for fire-and-forget stores. Only the newest
 * submitted value is written, writes never overlap, and a failed
 * write is retried automatically on a bounded backoff schedule as
 * well as on demand (for example when the app moves to the
 * background or the user taps a retry control).
 */

export interface RetryableSaveOptions<T> {
  /** Persist `value`; resolve true on success (throws count as failure). */
  write: (value: T) => Promise<boolean>;
  /** Called once when a write fails and the value stays unsaved. */
  onFailure?: (reason: string | null) => void;
  /** Called when a previously failed save has since succeeded. */
  onRecovered?: () => void;
  /** Backoff delays for automatic retries; defaults to 5s, 15s, 30s, 60s. */
  retryDelaysMs?: readonly number[];
}

export interface RetryableSave<T> {
  submit(value: T): void;
  /** Write now, ignoring any scheduled retry timer. */
  retryNow(): Promise<boolean>;
  /** Flush the newest pending value immediately. */
  flush(): Promise<boolean>;
  /** True while an unsaved value is waiting for a successful write. */
  hasUnsaved(): boolean;
  dispose(): void;
}

export function createRetryableSave<T>(options: RetryableSaveOptions<T>): RetryableSave<T> {
  const delays = options.retryDelaysMs ?? [5_000, 15_000, 30_000, 60_000];
  let latest: T | undefined;
  let dirty = false;
  let disposed = false;
  let inFlight: Promise<boolean> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryIndex = 0;
  let notifiedFailure = false;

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
      while (!disposed && dirty) {
        clearRetryTimer();
        dirty = false;
        let ok = false;
        let reason: string | null = null;
        try {
          ok = await options.write(latest as T);
        } catch (error) {
          ok = false;
          reason = error instanceof Error ? error.message : String(error);
        }
        if (disposed) return false;
        if (!ok) {
          dirty = true;
          scheduleRetry();
          notifiedFailure = true;
          options.onFailure?.(reason);
          return false;
        }
      }
      if (!disposed && !dirty && notifiedFailure) {
        notifiedFailure = false;
        retryIndex = 0;
        options.onRecovered?.();
      }
      return !dirty;
    });
    const tracked = run.finally(() => {
      inFlight = null;
    });
    inFlight = tracked;
    return tracked;
  };

  return {
    submit(value: T): void {
      if (disposed) return;
      latest = value;
      dirty = true;
      void flush();
    },
    retryNow(): Promise<boolean> {
      clearRetryTimer();
      if (!dirty) return Promise.resolve(true);
      return flush();
    },
    flush,
    hasUnsaved(): boolean {
      return dirty;
    },
    dispose(): void {
      disposed = true;
      clearRetryTimer();
    },
  };
}
