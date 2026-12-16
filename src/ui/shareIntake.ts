/**
 * Shared-file intake queue: pure bookkeeping for files handed to the
 * app by other apps. A source URI is accepted once while it waits in
 * the queue, while its copy is in flight, or after the copy succeeded
 * (consumed). Only a succeeded copy consumes the URI, so a failed or
 * cancelled copy can be delivered and tried again.
 */

export interface ShareSourceLike {
  uri: string;
  name: string;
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
}

/**
 * Append the incoming sources that are not already queued, in flight
 * or consumed, preserving order. Duplicate URIs inside the incoming
 * batch itself are accepted once. Returns the accepted sources.
 */
export function acceptShareSources<S extends ShareSourceLike>(
  incoming: readonly S[],
  queue: S[],
  inFlight: ReadonlySet<string>,
  consumed: ReadonlySet<string>,
): S[] {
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
