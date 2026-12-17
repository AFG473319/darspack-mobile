/**
 * Single in-flight registry for library-mutating operations.
 *
 * Import, sync, backup restore/export, library migration, and
 * assistant-driven file work all read or write the same stored
 * files. Running two of them at once can copy a moving target,
 * duplicate records, or let one operation's cancel token be
 * overwritten by another's. This module admits exactly one such
 * operation at a time: a second `acquireLibraryOperation` returns
 * null instead of displacing the running operation, and cancelling
 * goes through the active handle's token, so Cancel always stops
 * the operation that is actually running.
 *
 * The counted per-file gate in files.ts keeps its own contract
 * (writers and migrations coordinate through it); this registry is
 * the operation-level complement, held across a whole operation —
 * including any gaps between individual files — so no migration
 * or second operation can start in those gaps.
 */

/** Kinds of operation admitted through the registry. */
export type LibraryOperationKind =
  | 'migration'
  | 'import'
  | 'sync'
  | 'backup-restore'
  | 'backup-export'
  | 'ai';

/** Cooperative cancellation token handed to the running operation. */
export interface LibraryOperationToken {
  cancelled: boolean;
}

/** Handle for the one running operation. Releasing is idempotent. */
export interface LibraryOperationHandle {
  readonly kind: LibraryOperationKind;
  readonly token: LibraryOperationToken;
  /** True while this handle is still the active operation. */
  isActive(): boolean;
  /** End the operation. A no-op once released or superseded. */
  release(): void;
}

interface ActiveOperation {
  kind: LibraryOperationKind;
  token: LibraryOperationToken;
  handle: LibraryOperationHandle;
}

let active: ActiveOperation | null = null;

/**
 * Begin an operation. Returns its handle, or null when another
 * operation is already running — the running operation is never
 * displaced and its token is never overwritten.
 */
export function acquireLibraryOperation(
  kind: LibraryOperationKind,
): LibraryOperationHandle | null {
  if (active) return null;
  const token: LibraryOperationToken = { cancelled: false };
  const entry: ActiveOperation = {
    kind,
    token,
    handle: {
      kind,
      token,
      isActive: () => active === entry,
      release: () => releaseLibraryOperation(entry.handle),
    },
  };
  active = entry;
  return entry.handle;
}

/**
 * End the operation owned by `handle`. Idempotent, and a stale
 * handle never releases a newer operation's hold.
 */
export function releaseLibraryOperation(handle: LibraryOperationHandle | null | undefined): void {
  if (handle && active && active.handle === handle) {
    active = null;
  }
}

/** Whether any operation is running (optionally: one of `kind`). */
export function isLibraryOperationActive(kind?: LibraryOperationKind): boolean {
  if (!active) return false;
  return kind === undefined || active.kind === kind;
}

/** Kind of the running operation, or null when idle. */
export function activeLibraryOperationKind(): LibraryOperationKind | null {
  return active ? active.kind : null;
}

/** Token of the running operation, or null when idle. */
export function activeLibraryOperationToken(): LibraryOperationToken | null {
  return active ? active.token : null;
}

/**
 * Cancel the running operation by flagging its token. The
 * operation keeps its hold until it unwinds and releases, so no
 * new operation can start into the gap. With `kind`, only a
 * running operation of that kind is cancelled. Returns true when
 * a token was flagged.
 */
export function cancelLibraryOperation(kind?: LibraryOperationKind): boolean {
  if (!active) return false;
  if (kind !== undefined && active.kind !== kind) return false;
  active.token.cancelled = true;
  return true;
}
