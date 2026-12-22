/**
 * Shared-file intake queue: pure bookkeeping for files handed to the
 * app by other apps. A source URI is accepted once while it waits in
 * the queue or while its copy is in flight. A succeeded copy marks
 * the URI consumed for one delivery window only, so a repeated
 * delivery of the same share is skipped while a later, deliberate
 * share of the same URI is accepted again. Only a succeeded copy
 * consumes the URI, so a failed copy can be retried and a cancelled
 * copy is dropped instead of being queued again.
 */

export interface ShareSourceLike {
  uri: string;
  name: string;
}

/** How long a succeeded copy dedupes a redelivery of the same URI. */
export const SHARE_CONSUMED_WINDOW_MS = 2 * 60 * 1000;

/** Base delay before an automatic retry of a failed queued share. */
export const SHARE_RETRY_BASE_DELAY_MS = 1500;

/** Automatic retries of a failed batch before it stays surfaced for a manual retry. */
export const MAX_SHARE_AUTO_RETRIES = 2;

/** Polls of a blocked queue before it stops retrying on a timer. */
export const MAX_SHARE_BLOCKED_POLLS = 20;

/** Consumed URIs with their dedupe expiry (epoch ms), pruned on use. */
export type ConsumedShares = Map<string, number>;

/** Drop consumed entries whose delivery window has passed. */
export function pruneConsumedShares(
  consumed: ConsumedShares,
  now: number = Date.now(),
): ConsumedShares {
  for (const [uri, expiresAt] of consumed) {
    if (expiresAt <= now) consumed.delete(uri);
  }
  return consumed;
}

export function isShareConsumed(
  consumed: ReadonlyMap<string, number>,
  uri: string,
  now: number = Date.now(),
): boolean {
  const expiresAt = consumed.get(uri);
  return expiresAt !== undefined && expiresAt > now;
}

/** Mark a URI consumed until the end of its delivery window. */
export function markShareConsumed(
  consumed: ConsumedShares,
  uri: string,
  now: number = Date.now(),
  windowMs: number = SHARE_CONSUMED_WINDOW_MS,
): void {
  pruneConsumedShares(consumed, now);
  consumed.set(uri, now + windowMs);
}

/** Outcome of one import attempt over a batch of sources. */
export interface ShareImportOutcome<S> {
  /** Sources whose copy finished and whose record was stored. */
  added: readonly S[];
  /** Sources that were not copied, in batch order. */
  notAdded: readonly S[];
  cancelled: boolean;
  /** The import never started (another import or a migration owns the library). */
  blocked: boolean;
  /**
   * Why a blocked import never started, when known: 'busy' (another
   * import, the assistant, or a file operation), 'migration', or
   * 'corrupt' (the catalog blocker). Callers that surface a blocked
   * picker import can tell the user what to wait for.
   */
  blockedReason?: 'busy' | 'migration' | 'corrupt';
}

/**
 * Append the incoming sources that are not already queued, in flight
 * or consumed within its delivery window, preserving order.
 * Duplicate URIs inside the incoming batch itself are accepted once.
 * Returns the accepted sources.
 */
export function acceptShareSources<S extends ShareSourceLike>(
  incoming: readonly S[],
  queue: S[],
  inFlight: ReadonlySet<string>,
  consumed: ConsumedShares,
  now: number = Date.now(),
): S[] {
  pruneConsumedShares(consumed, now);
  const queuedUris = new Set(queue.map((source) => source.uri));
  const accepted: S[] = [];
  for (const source of incoming) {
    if (!source || !source.uri) continue;
    if (consumed.has(source.uri) || inFlight.has(source.uri) || queuedUris.has(source.uri)) continue;
    queuedUris.add(source.uri);
    queue.push(source);
    accepted.push(source);
  }
  return accepted;
}

/** Split a copied batch into the sources that landed and the rest. */
export function partitionShareOutcome<S>(
  batch: readonly S[],
  added: readonly S[],
): { succeeded: S[]; remaining: S[] } {
  const addedSet = new Set<S>(added);
  const succeeded: S[] = [];
  const remaining: S[] = [];
  for (const source of batch) {
    if (addedSet.has(source)) succeeded.push(source);
    else remaining.push(source);
  }
  return { succeeded, remaining };
}

export type ShareDrainDisposition = 'complete' | 'blocked' | 'cancelled' | 'failed';

/**
 * What the drain loop does with the sources that did not land:
 * a blocked import never started, so its batch stays queued; a
 * user-cancelled batch is dropped; any other failure is held as a
 * failed queued share to surface with retry/discard.
 */
export function shareDrainDisposition(
  outcome: Pick<ShareImportOutcome<unknown>, 'blocked' | 'cancelled'>,
  remainingCount: number,
): ShareDrainDisposition {
  if (outcome.blocked) return 'blocked';
  if (remainingCount <= 0) return 'complete';
  if (outcome.cancelled) return 'cancelled';
  return 'failed';
}

/** Delay before the next automatic retry (attemptsUsed already made). */
export function shareRetryDelayMs(attemptsUsed: number): number {
  return SHARE_RETRY_BASE_DELAY_MS * (Math.max(0, attemptsUsed) + 1);
}

/** Whether another automatic retry is allowed within the bounded budget. */
export function shouldAutoRetryShare(
  attemptsUsed: number,
  maxAttempts: number = MAX_SHARE_AUTO_RETRIES,
): boolean {
  return attemptsUsed < maxAttempts;
}

/** Merge failed sources into the held list once per URI, preserving order. */
export function mergeFailedShares<S extends ShareSourceLike>(
  held: readonly S[],
  incoming: readonly S[],
): S[] {
  const seen = new Set(held.map((source) => source.uri));
  const merged = [...held];
  for (const source of incoming) {
    if (!source?.uri || seen.has(source.uri)) continue;
    seen.add(source.uri);
    merged.push(source);
  }
  return merged;
}
