import { describe, expect, it } from 'vitest';
import type { LoadedCatalog } from './catalogStorage';
import {
  decideBlockerRestoreOutcome,
  evaluateCatalogLoad,
  isIncompleteCatalogHoldReason,
  nextIdFloorFromStoredNames,
  parseSweepHold,
} from './catalogBoot';

function loaded(overrides: Partial<LoadedCatalog> = {}): LoadedCatalog {
  return {
    catalog: { files: [], nextId: 1 },
    corrupt: false,
    primaryCorrupt: false,
    backupCorrupt: false,
    repaired: false,
    slotsDisagree: false,
    recoveredFromBackup: false,
    quarantined: false,
    primaryPreserved: true,
    backupPreserved: true,
    status: 'ok',
    source: 'primary',
    readFailed: false,
    primaryReadFailed: false,
    backupReadFailed: false,
    generation: 3,
    error: null,
    ...overrides,
  };
}

describe('evaluateCatalogLoad', () => {
  it('allows sweeping and boot persistence after a clean agreeing load', () => {
    const result = evaluateCatalogLoad({
      loaded: loaded(),
      persistedHold: false,
      missingHasLeftovers: false,
      rootReliable: true,
      chatRefsReliable: true,
    });
    expect(result.blocked).toBe(false);
    expect(result.sweepSafe).toBe(true);
    expect(result.holdActive).toBe(false);
    expect(result.persistBootCatalog).toBe(true);
  });

  it('holds the sweep after a corrupt primary recovered from backup', () => {
    const result = evaluateCatalogLoad({
      loaded: loaded({
        corrupt: true,
        primaryCorrupt: true,
        recoveredFromBackup: true,
        source: 'backup',
      }),
      persistedHold: false,
      missingHasLeftovers: false,
      rootReliable: true,
      chatRefsReliable: true,
    });
    expect(result.sweepSafe).toBe(false);
    expect(result.holdActive).toBe(true);
    expect(result.holdReasons).toContain('corrupt-load');
    expect(result.holdReasons).toContain('recovered-backup');
  });

  it('keeps the hold across a second, clean-looking boot (two-boot sweep protection)', () => {
    // Boot 1 recovered an older backup and saved it to both slots.
    // Boot 2 therefore reads two clean agreeing slots, but the
    // persisted hold must still stop unreferenced files being swept.
    const result = evaluateCatalogLoad({
      loaded: loaded(),
      persistedHold: true,
      missingHasLeftovers: false,
      rootReliable: true,
      chatRefsReliable: true,
    });
    expect(result.sweepSafe).toBe(false);
    expect(result.holdActive).toBe(true);
    expect(result.blocked).toBe(false);
    expect(result.blockedOnlyByHold).toBe(true);
  });

  it('does not sweep when a missing primary was filled from a stale backup', () => {
    const result = evaluateCatalogLoad({
      loaded: loaded({ source: 'backup', recoveredFromBackup: true }),
      persistedHold: false,
      missingHasLeftovers: false,
      rootReliable: true,
      chatRefsReliable: true,
    });
    expect(result.sweepSafe).toBe(false);
    expect(result.holdReasons).toContain('recovered-backup');
  });

  it('blocks a missing catalog when stored files or chat references remain', () => {
    const result = evaluateCatalogLoad({
      loaded: loaded({ status: 'missing', source: 'none', generation: null }),
      persistedHold: false,
      missingHasLeftovers: true,
      rootReliable: true,
      chatRefsReliable: true,
    });
    expect(result.blocked).toBe(true);
    expect(result.sweepSafe).toBe(false);
    expect(result.holdReasons).toContain('missing-with-leftovers');
  });

  it('blocks a missing catalog when chat references could not be read', () => {
    const result = evaluateCatalogLoad({
      loaded: loaded({ status: 'missing', source: 'none', generation: null }),
      persistedHold: false,
      missingHasLeftovers: false,
      rootReliable: true,
      chatRefsReliable: false,
    });
    expect(result.blocked).toBe(true);
  });

  it('blocks persistence and sweeping when the library root is unreliable', () => {
    const result = evaluateCatalogLoad({
      loaded: loaded(),
      persistedHold: false,
      missingHasLeftovers: false,
      rootReliable: false,
      chatRefsReliable: true,
    });
    expect(result.blocked).toBe(true);
    expect(result.sweepSafe).toBe(false);
    expect(result.persistBootCatalog).toBe(false);
    expect(result.holdReasons).toContain('library-root-unreadable');
  });

  it('does not persist the boot catalog over disagreeing or repaired slots', () => {
    const disagreeing = evaluateCatalogLoad({
      loaded: loaded({ slotsDisagree: true }),
      persistedHold: false,
      missingHasLeftovers: false,
      rootReliable: true,
      chatRefsReliable: true,
    });
    expect(disagreeing.persistBootCatalog).toBe(false);
    expect(disagreeing.sweepSafe).toBe(false);

    const repaired = evaluateCatalogLoad({
      loaded: loaded({ repaired: true }),
      persistedHold: false,
      missingHasLeftovers: false,
      rootReliable: true,
      chatRefsReliable: true,
    });
    expect(repaired.persistBootCatalog).toBe(false);
    expect(repaired.sweepSafe).toBe(false);
    expect(repaired.holdReasons).toContain('repaired-load');
  });

  it('does not persist over a corrupt slot whose contents were not preserved', () => {
    const result = evaluateCatalogLoad({
      loaded: loaded({
        primaryCorrupt: true,
        primaryPreserved: false,
        source: 'backup',
        recoveredFromBackup: true,
        corrupt: true,
      }),
      persistedHold: false,
      missingHasLeftovers: false,
      rootReliable: true,
      chatRefsReliable: true,
    });
    expect(result.persistBootCatalog).toBe(false);
  });
});

describe('decideBlockerRestoreOutcome', () => {
  it('keeps the blocker after a cancelled restore', () => {
    expect(decideBlockerRestoreOutcome({ cancelled: true, failed: 0 })).toBe('keep-blocked');
    expect(decideBlockerRestoreOutcome({ cancelled: true, failed: 4 })).toBe('keep-blocked');
  });

  it('requires confirmation after a partially failed restore', () => {
    expect(decideBlockerRestoreOutcome({ cancelled: false, failed: 1 })).toBe('confirm-unblock');
  });

  it('unblocks only after a clean restore', () => {
    expect(decideBlockerRestoreOutcome({ cancelled: false, failed: 0 })).toBe('unblock');
  });
});

describe('parseSweepHold', () => {
  it('treats an unreadable marker as an unknown hold', () => {
    expect(parseSweepHold('not json')).toEqual({ reason: 'unknown', heldAt: null });
    expect(parseSweepHold('{"reason":"bogus"}')).toEqual({ reason: 'unknown', heldAt: null });
  });

  it('returns null only when no marker is stored', () => {
    expect(parseSweepHold(null)).toBeNull();
    expect(parseSweepHold(undefined)).toBeNull();
    expect(parseSweepHold('')).toBeNull();
  });
});

describe('nextIdFloorFromStoredNames', () => {
  it('floors past numeric stored-name prefixes and referenced ids', () => {
    expect(nextIdFloorFromStoredNames(['3-a.pdf', '17-b.docx', 'notes.txt'], [9])).toBe(18);
    expect(nextIdFloorFromStoredNames([], [])).toBe(1);
  });
});

describe('isIncompleteCatalogHoldReason and unpreserved copies', () => {
  it('marks catalog-uncertainty holds as incomplete-catalog reasons', () => {
    expect(isIncompleteCatalogHoldReason('slots-disagree')).toBe(true);
    expect(isIncompleteCatalogHoldReason('repaired-load')).toBe(true);
    expect(isIncompleteCatalogHoldReason('corrupt-load')).toBe(true);
    expect(isIncompleteCatalogHoldReason('unknown')).toBe(true);
    expect(isIncompleteCatalogHoldReason('fresh-start')).toBe(false);
    expect(isIncompleteCatalogHoldReason('blocker-restore')).toBe(false);
    expect(isIncompleteCatalogHoldReason(null)).toBe(false);
  });

  it('blocks when a divergent or pre-repair slot could not be preserved', () => {
    const baseInput = {
      persistedHold: false,
      missingHasLeftovers: false,
      rootReliable: true,
      chatRefsReliable: true,
    };
    expect(
      evaluateCatalogLoad({
        ...baseInput,
        loaded: loaded({ slotsDisagree: true, divergentPreserved: false }),
      }).blocked,
    ).toBe(true);
    expect(
      evaluateCatalogLoad({
        ...baseInput,
        loaded: loaded({ repaired: true, repairedPreserved: false }),
      }).blocked,
    ).toBe(true);
    expect(
      evaluateCatalogLoad({
        ...baseInput,
        loaded: loaded({ slotsDisagree: true, divergentPreserved: true }),
      }).blocked,
    ).toBe(false);
  });
});
