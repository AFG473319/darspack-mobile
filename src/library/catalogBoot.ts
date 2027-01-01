// Boot-time catalog safety decisions and the persisted sweep hold.
//
// Orphan sweeping deletes every stored file the catalog does not
// reference, so it is only safe when the loaded catalog is known to
// account for every stored file: both slots read cleanly, agree,
// needed no repair, and were not recovered from the backup slot.
// Whenever that cannot be shown — a corrupt, unreadable, divergent
// or repaired load, a recovery from the backup slot, a missing
// catalog over leftover files, or an unreadable library root — a
// hold marker is persisted in AsyncStorage. The marker survives
// restarts and catalog saves, so a later clean-looking load (for
// example after a recovered copy was saved to both slots) still
// does not sweep. It is cleared only when the user explicitly
// decides what happens to the unreferenced files.
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LoadedCatalog } from './catalogStorage';

export const SWEEP_HOLD_KEY = 'darspack.catalog.sweepHold.v1';

export type SweepHoldReason =
  | 'corrupt-load'
  | 'read-failed-load'
  | 'slots-disagree'
  | 'recovered-backup'
  | 'repaired-load'
  | 'missing-with-leftovers'
  | 'library-root-unreadable'
  | 'fresh-start'
  | 'blocker-restore'
  | 'unknown';

export interface SweepHold {
  reason: SweepHoldReason;
  /** Epoch milliseconds when the hold was recorded; null when unknown. */
  heldAt: number | null;
}

const HOLD_REASONS: readonly SweepHoldReason[] = [
  'corrupt-load',
  'read-failed-load',
  'slots-disagree',
  'recovered-backup',
  'repaired-load',
  'missing-with-leftovers',
  'library-root-unreadable',
  'fresh-start',
  'blocker-restore',
  'unknown',
];

/**
 * Parse a stored hold marker. Any present-but-unreadable marker is
 * treated as an unknown hold: when in doubt, do not sweep.
 */
export function parseSweepHold(text: string | null | undefined): SweepHold | null {
  if (!text) return null;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>;
      const reason = record.reason;
      if (typeof reason === 'string' && (HOLD_REASONS as readonly string[]).includes(reason)) {
        const at = record.heldAt;
        return {
          reason: reason as SweepHoldReason,
          heldAt: typeof at === 'number' && Number.isFinite(at) ? Math.trunc(at) : null,
        };
      }
    }
  } catch {
    // Fall through to the conservative result below.
  }
  return { reason: 'unknown', heldAt: null };
}

/**
 * Hold reasons where the loaded catalog may not describe every stored
 * file: files the current catalog does not reference may belong to
 * records in another copy or a dropped entry. For these, deleting
 * unreferenced files outright is never offered without a separate
 * explicit warning, and moving them to holding is the safe default.
 */
export function isIncompleteCatalogHoldReason(reason: SweepHoldReason | null): boolean {
  switch (reason) {
    case 'corrupt-load':
    case 'read-failed-load':
    case 'slots-disagree':
    case 'recovered-backup':
    case 'repaired-load':
    case 'missing-with-leftovers':
    case 'library-root-unreadable':
    case 'unknown':
      return true;
    case 'fresh-start':
    case 'blocker-restore':
    default:
      return false;
  }
}

/**
 * Load the persisted sweep hold without throwing. A failed read is
 * reported as an unknown hold rather than as no hold, so a storage
 * problem can never silently re-enable sweeping.
 */
export async function loadSweepHold(): Promise<SweepHold | null> {
  try {
    return parseSweepHold(await AsyncStorage.getItem(SWEEP_HOLD_KEY));
  } catch {
    return { reason: 'unknown', heldAt: null };
  }
}

/** Persist the sweep hold. Returns false when the marker could not be stored. */
export async function setSweepHold(reason: SweepHoldReason): Promise<boolean> {
  try {
    await AsyncStorage.setItem(SWEEP_HOLD_KEY, JSON.stringify({ v: 1, reason, heldAt: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

/** Remove the persisted sweep hold. Returns false when removal failed. */
export async function clearSweepHold(): Promise<boolean> {
  try {
    await AsyncStorage.removeItem(SWEEP_HOLD_KEY);
    return true;
  } catch {
    return false;
  }
}

export interface CatalogLoadEvaluationInput {
  loaded: LoadedCatalog;
  /** True when a sweep-hold marker from an earlier load or decision is present. */
  persistedHold: boolean;
  /** True when stored files (or chat file references) exist without a catalog. */
  missingHasLeftovers: boolean;
  /** False when the configured library root could not be read. */
  rootReliable: boolean;
  /** False when saved chats could not be read, so their file references are unknown. */
  chatRefsReliable: boolean;
}

export interface CatalogLoadEvaluation {
  /** The corrupt-catalog blocker must be shown and persistence held. */
  blocked: boolean;
  /** Unreferenced stored files may be swept against this catalog. */
  sweepSafe: boolean;
  /** A sweep hold must be (or already is) in effect after this load. */
  holdActive: boolean;
  /** Reasons this load itself requires a hold (empty when the load is certain). */
  holdReasons: SweepHoldReason[];
  /**
   * Whether committing this loaded catalog may persist it. False when
   * saving would overwrite a divergent slot, a corrupt slot whose
   * contents were not preserved, a repaired form, or when blocked.
   */
  persistBootCatalog: boolean;
  /**
   * True when the persisted hold is the only thing preventing a
   * sweep: the catalog itself is certain, so the user may decide
   * what happens to the unreferenced files.
   */
  blockedOnlyByHold: boolean;
}

/** Decide sweep safety, blocking and boot persistence for one catalog load. */
export function evaluateCatalogLoad(input: CatalogLoadEvaluationInput): CatalogLoadEvaluation {
  const { loaded } = input;
  const holdReasons: SweepHoldReason[] = [];
  if (loaded.primaryCorrupt || loaded.backupCorrupt || loaded.status === 'corrupt') {
    holdReasons.push('corrupt-load');
  }
  if (loaded.readFailed || loaded.status === 'read-failed') holdReasons.push('read-failed-load');
  if (loaded.slotsDisagree) holdReasons.push('slots-disagree');
  if (loaded.recoveredFromBackup) holdReasons.push('recovered-backup');
  if (loaded.repaired) holdReasons.push('repaired-load');
  if (input.missingHasLeftovers) holdReasons.push('missing-with-leftovers');
  if (!input.rootReliable) holdReasons.push('library-root-unreadable');

  const unpreservedDivergence =
    (loaded.slotsDisagree && loaded.divergentPreserved === false) ||
    (loaded.repaired && loaded.repairedPreserved === false);

  const blocked =
    loaded.status === 'corrupt' ||
    loaded.status === 'read-failed' ||
    (loaded.source === 'none' && loaded.status !== 'missing') ||
    input.missingHasLeftovers ||
    (loaded.status === 'missing' && !input.chatRefsReliable) ||
    unpreservedDivergence ||
    !input.rootReliable;

  const sweepSafeIgnoringHold =
    loaded.status === 'ok' &&
    !loaded.readFailed &&
    !loaded.primaryCorrupt &&
    !loaded.backupCorrupt &&
    !loaded.slotsDisagree &&
    !loaded.recoveredFromBackup &&
    !loaded.repaired &&
    !input.missingHasLeftovers &&
    input.rootReliable;

  const unpreservedCorrupt =
    (loaded.primaryCorrupt && !loaded.primaryPreserved) ||
    (loaded.backupCorrupt && !loaded.backupPreserved);

  return {
    blocked,
    sweepSafe: sweepSafeIgnoringHold && !input.persistedHold && holdReasons.length === 0,
    holdActive: input.persistedHold || holdReasons.length > 0,
    holdReasons,
    persistBootCatalog: !blocked && !loaded.slotsDisagree && !unpreservedCorrupt && !loaded.repaired,
    blockedOnlyByHold: sweepSafeIgnoringHold && input.persistedHold,
  };
}

export type BlockerRestoreOutcome = 'unblock' | 'confirm-unblock' | 'keep-blocked';

/**
 * Decide whether restoring a backup out of the blocked state may
 * unblock and persist the catalog. A cancelled restore, or one with
 * failed entries, must not silently replace the blocked catalog:
 * the caller keeps the blocker (the user may still confirm after
 * seeing the restored/failed counts).
 */
export function decideBlockerRestoreOutcome(input: {
  cancelled: boolean;
  failed: number;
}): BlockerRestoreOutcome {
  if (input.cancelled) return 'keep-blocked';
  if (input.failed > 0) return 'confirm-unblock';
  return 'unblock';
}

/**
 * Smallest safe next id given stored file names still on disk and
 * file ids referenced elsewhere (for example by saved chats): one
 * past every numeric stored-name prefix and every referenced id.
 */
export function nextIdFloorFromStoredNames(
  storedNames: readonly string[],
  referencedIds: readonly number[],
): number {
  let floor = 1;
  const consider = (id: number): void => {
    if (Number.isFinite(id) && Math.trunc(id) >= floor) floor = Math.trunc(id) + 1;
  };
  for (const name of storedNames) {
    const match = /^(\d+)-/.exec(name);
    if (match) consider(Number(match[1]));
  }
  for (const id of referencedIds) consider(id);
  return floor;
}
