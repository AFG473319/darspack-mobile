// Catalog persistence (AsyncStorage). Loads never throw: the
// outcome is reported in the result instead. A missing store reads
// as an empty library with status 'missing'; corrupt data, slot
// read failures and backup recovery are reported explicitly rather
// than masquerading as an authoritative empty library. A corrupt
// slot copy is quarantined verbatim before falling back to the
// other slot, and a slot is only refilled from the winning copy
// when its corrupt contents were preserved (or it was readable and
// known to be missing or older).
//
// Every save writes the same generation-tagged, checksum-bearing
// payload to the primary and backup slots, so a save whose primary
// write fails but whose backup write succeeds is still the newest
// copy on the next load. The tags sit beside the legacy
// { files, nextId } fields: payloads written before tagging existed
// still parse (generation 0, no checksum), and older builds can
// still read tagged payloads. On load the newest valid copy wins;
// at equal generation a checksum-valid copy outranks an untagged
// one, and the primary wins a remaining tie. A payload whose
// checksum is present but does not match its contents is treated
// as corrupt, so valid-JSON damage cannot win by generation and
// cannot be propagated into the other slot by a later save.
//
// Saves reject on failure so callers can surface a failed save
// instead of believing the catalog was stored; saveCatalogDetailed
// reports the same outcome without throwing. Saves are serialized
// inside this module, so direct callers cannot interleave slot
// writes with a queued save of a different snapshot. Load state is
// kept for the session: a slot that could not be read at load, or
// whose corrupt contents could not be preserved at load, is
// re-read before the next save and is never overwritten blindly;
// the re-read decodes the slot and quarantines it when corrupt,
// so a readable-but-corrupt slot is preserved before any write,
// and a save is refused outright when that re-read shows a newer
// valid generation than the loaded copy (the unread slot may hold
// records the loaded copy does not know). Generations are issued
// in-process monotonically seeded from the loaded slots, so a
// later save always out-ranks every payload already on disk even
// within one wall-clock millisecond or after the clock moves
// backwards, without re-reading both slots on every save.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseCatalogRaw, type Catalog } from './catalog';

export const CATALOG_KEY = 'darspack.catalog.v1';
export const CATALOG_BACKUP_KEY = 'darspack.catalog.v1.backup';
export const CATALOG_CORRUPT_KEY = 'darspack.catalog.v1.corrupt';
export const CATALOG_BACKUP_CORRUPT_KEY = 'darspack.catalog.v1.backup.corrupt';
export const CATALOG_DIVERGENT_KEY = 'darspack.catalog.v1.divergent';
export const CATALOG_BACKUP_DIVERGENT_KEY = 'darspack.catalog.v1.backup.divergent';
export const CATALOG_REPAIRED_KEY = 'darspack.catalog.v1.repaired';
export const CATALOG_BACKUP_REPAIRED_KEY = 'darspack.catalog.v1.backup.repaired';

/**
 * Hard ceiling for one stored catalog payload on load. Payloads in
 * either slot above this size are treated as corrupt on load, so a
 * damaged or runaway value cannot be parsed as the library.
 */
export const MAX_CATALOG_PAYLOAD_CHARS = 4 * 1024 * 1024;

/**
 * Ceiling for a payload this build writes. Android AsyncStorage
 * reads rows through a SQLite CursorWindow of roughly 2 MB per row;
 * keeping written values well below that window avoids saving a
 * catalog that later fails to read on the device.
 */
export const MAX_CATALOG_WRITE_CHARS = 1_500_000;

/** Maximum archived quarantine copies kept per slot key. */
export const MAX_QUARANTINE_ARCHIVES = 8;

/** No stored value in either slot: a legitimately empty library. */
export type CatalogLoadStatus = 'ok' | 'missing' | 'corrupt' | 'read-failed';

export type CatalogLoadSource = 'primary' | 'backup' | 'none';

export interface LoadedCatalog {
  catalog: Catalog;
  /**
   * True when the primary slot held present-but-unusable data.
   * When no valid copy could be loaded at all, true when a slot
   * held present-but-unusable data.
   */
  corrupt: boolean;
  /** True when the primary slot held present-but-unusable data. */
  primaryCorrupt: boolean;
  /** True when the backup slot held present-but-unusable data. */
  backupCorrupt: boolean;
  /**
   * True when the chosen copy needed repair at load (a duplicate-id
   * record kept under a fresh id, or a duplicate stored name
   * regenerated). The repaired records are included in `catalog`.
   */
  repaired: boolean;
  /**
   * True when both slots held valid copies at the same generation
   * and trust level with different contents: neither copy can be
   * shown newer, so the loaded catalog is not a safe basis for
   * treating any stored file as unreferenced.
   */
  slotsDisagree: boolean;
  /**
   * Present only when `slotsDisagree`: true when the non-loaded
   * slot's raw text was preserved under a quarantine key before any
   * later save may overwrite it.
   */
  divergentPreserved?: boolean;
  /**
   * Present only when `repaired`: true when the loaded slot's raw
   * (pre-repair) text was preserved under a quarantine key.
   */
  repairedPreserved?: boolean;
  recoveredFromBackup: boolean;
  /** True when a corrupt slot copy was newly quarantined by this load. */
  quarantined: boolean;
  /**
   * True when the primary slot's corrupt contents (if any) are
   * preserved in its quarantine key — already stored verbatim or
   * written by this load. False only for a corrupt slot whose
   * preservation failed; such a slot must not be overwritten.
   */
  primaryPreserved: boolean;
  /** Backup-slot counterpart of `primaryPreserved`. */
  backupPreserved: boolean;
  /** 'ok' when a valid copy was loaded, from whichever slot. */
  status: CatalogLoadStatus;
  source: CatalogLoadSource;
  /** True when any slot read failed, even if the other slot loaded. */
  readFailed: boolean;
  primaryReadFailed: boolean;
  backupReadFailed: boolean;
  /**
   * Generation of the loaded copy; 0 for a legacy untagged payload,
   * null when no valid copy was loaded.
   */
  generation: number | null;
  /** Message of the first slot read failure, if any. */
  error: string | null;
}

export interface SaveCatalogResult {
  /** True only when both slots were written. */
  ok: boolean;
  generation: number;
  primaryWritten: boolean;
  backupWritten: boolean;
  /** Message of the first write failure, if any. */
  error: string | null;
}

const GENERATION_FIELD = 'storageGen';
const CHECKSUM_FIELD = 'storageChecksum';

const NEWER_COPY_ERROR =
  'A newer catalog copy appeared in a slot that could not be read at load; refusing to overwrite it.';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function emptyCatalog(): Catalog {
  return { files: [], nextId: 1 };
}

function fnv1a32(text: string, seed: number): number {
  let hash = seed;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Content checksum of a payload core, two independent FNV-1a
 * hashes rendered as hex. This detects accidental damage (bit
 * flips, truncation that still parses, overwritten fields) in a
 * slot; it is not a signature and does not authenticate the data.
 */
function catalogChecksum(core: string): string {
  const a = fnv1a32(core, 0x811c9dc5).toString(16).padStart(8, '0');
  const b = fnv1a32(core, 0x9e3779b9).toString(16).padStart(8, '0');
  return a + b;
}

function payloadCore(files: unknown, nextId: unknown, generation: number): string {
  return JSON.stringify({ files, nextId, [GENERATION_FIELD]: generation });
}

/**
 * Checksum state of a decoded payload: 'valid' (present and matches
 * the contents), 'mismatch' (present but wrong — the payload is
 * damaged), or 'absent' (written before checksums existed).
 */
function checksumState(raw: unknown, generation: number): 'valid' | 'mismatch' | 'absent' {
  if (!isRecord(raw)) return 'absent';
  const sum = raw[CHECKSUM_FIELD];
  if (typeof sum !== 'string') return 'absent';
  return catalogChecksum(payloadCore(raw.files, raw.nextId, generation)) === sum ? 'valid' : 'mismatch';
}

function generationOfValue(raw: unknown): number {
  if (!isRecord(raw)) return 0;
  const gen = raw[GENERATION_FIELD];
  return typeof gen === 'number' && Number.isFinite(gen) ? Math.max(0, Math.trunc(gen)) : 0;
}

function encodeCatalogPayload(catalog: Catalog, generation: number): string {
  // Serialize the file list once and assemble the checksum core and
  // final payload around the same JSON text, so a large catalog is
  // not stringified twice on every save.
  const filesJson = JSON.stringify(catalog.files);
  const nextIdJson = JSON.stringify(catalog.nextId) ?? '1';
  const generationJson = JSON.stringify(generation) ?? '0';
  const core = `{"files":${filesJson},"nextId":${nextIdJson},"${GENERATION_FIELD}":${generationJson}}`;
  const sum = catalogChecksum(core);
  return `${core.slice(0, -1)},"${CHECKSUM_FIELD}":${JSON.stringify(sum)}}`;
}

interface SlotRead {
  key: string;
  text: string | null;
  readFailed: boolean;
  error: string | null;
}

/** Read one slot without throwing; a failure is reported, not hidden. */
async function readSlot(key: string): Promise<SlotRead> {
  try {
    return { key, text: await AsyncStorage.getItem(key), readFailed: false, error: null };
  } catch (error) {
    return { key, text: null, readFailed: true, error: errorMessage(error) };
  }
}

interface SlotData {
  read: SlotRead;
  /** A present value that does not parse as a catalog (or fails its checksum). */
  corrupt: boolean;
  /** A present value that parses as a catalog. */
  valid: boolean;
  /** Generation tag when valid (0 for legacy payloads), otherwise null. */
  generation: number | null;
  /** True when the payload carries a checksum that matches its contents. */
  checksummed: boolean;
  catalog: Catalog;
  repaired: boolean;
}

function decodeSlot(read: SlotRead): SlotData {
  const text = read.text;
  if (read.readFailed || !text) {
    return { read, corrupt: false, valid: false, generation: null, checksummed: false, catalog: emptyCatalog(), repaired: false };
  }
  if (text.length > MAX_CATALOG_PAYLOAD_CHARS) {
    return { read, corrupt: true, valid: false, generation: null, checksummed: false, catalog: emptyCatalog(), repaired: false };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { read, corrupt: true, valid: false, generation: null, checksummed: false, catalog: emptyCatalog(), repaired: false };
  }
  const generation = generationOfValue(raw);
  const sumState = checksumState(raw, generation);
  const parsed = parseCatalogRaw(raw);
  // A tagged payload (generation above 0) must carry a checksum: a
  // removed or mistyped checksum field must not decay into legacy
  // trust, or the copy could outrank a checksummed older one on
  // its generation alone and propagate through the next save.
  if (
    parsed.corrupt ||
    sumState === 'mismatch' ||
    (generation > 0 && sumState === 'absent')
  ) {
    return { read, corrupt: true, valid: false, generation: null, checksummed: false, catalog: emptyCatalog(), repaired: false };
  }
  return {
    read,
    corrupt: false,
    valid: true,
    generation,
    checksummed: sumState === 'valid',
    catalog: parsed.catalog,
    repaired: parsed.repaired,
  };
}

/** True when `candidate` should lose to `chosen` on generation/trust alone. */
function isOlder(candidate: SlotData, chosen: SlotData): boolean {
  if (!candidate.valid) return true;
  const candidateGen = candidate.generation ?? 0;
  const chosenGen = chosen.generation ?? 0;
  if (candidateGen !== chosenGen) return candidateGen < chosenGen;
  return !candidate.checksummed && chosen.checksummed;
}

let quarantineArchiveCounter = 0;

/**
 * Archive the copy currently held at `corruptKey` before it is
 * replaced, keeping a bounded list of archive keys. Throws when the
 * archive copy cannot be written, so the caller leaves `corruptKey`
 * untouched instead of destroying the only preserved copy.
 */
async function archiveExistingQuarantine(existing: string, corruptKey: string): Promise<void> {
  quarantineArchiveCounter += 1;
  const archiveKey = `${corruptKey}.archive.${Date.now().toString(36)}.${quarantineArchiveCounter.toString(36)}`;
  await AsyncStorage.setItem(archiveKey, existing);

  const indexKey = `${corruptKey}.archiveIndex`;
  let keys: string[] = [];
  try {
    const raw = await AsyncStorage.getItem(indexKey);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      keys = parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    keys = [];
  }
  const nextKeys = [...keys.filter((key) => key !== archiveKey), archiveKey];
  const overflow = nextKeys.slice(0, Math.max(0, nextKeys.length - MAX_QUARANTINE_ARCHIVES));
  const keptKeys = nextKeys.slice(Math.max(0, nextKeys.length - MAX_QUARANTINE_ARCHIVES));
  try {
    await AsyncStorage.setItem(indexKey, JSON.stringify(keptKeys));
    for (const staleKey of overflow) {
      try {
        await AsyncStorage.removeItem(staleKey);
      } catch {
        // Pruning stale archives is best-effort.
      }
    }
  } catch {
    // The archive key itself is written; index failure must not drop it.
  }
}

/**
 * Preserve a raw slot text in its quarantine key. Returns 'written'
 * when stored now, 'already' when the identical text was already
 * stored, and 'failed' when preservation failed — in which case the
 * caller must not overwrite the source slot.
 *
 * The latest text lives at `corruptKey` (so existing readers and
 * failure handling for that key keep working), and whenever a
 * different copy already occupies `corruptKey` that previous copy
 * is archived first under a timestamped archive key. A distinct
 * later corruption or divergence therefore never destroys an
 * earlier preserved payload.
 */
async function quarantineSlot(text: string, corruptKey: string): Promise<'written' | 'already' | 'failed'> {
  try {
    const existing = await AsyncStorage.getItem(corruptKey);
    if (existing === text) return 'already';
    if (existing !== null && existing !== '') {
      try {
        await archiveExistingQuarantine(existing, corruptKey);
      } catch {
        return 'failed';
      }
    }
    await AsyncStorage.setItem(corruptKey, text);
    return 'written';
  } catch {
    return 'failed';
  }
}

// Session load state (see the module header). `protected*` slots
// could not be read at load, or hold corrupt contents that could
// not be preserved; their contents are unknown or unpreserved and
// may be newer than the loaded copy, so saves re-read them first
// and never write them blindly. `trustedGeneration` is the newest
// generation this session has loaded or issued itself.
let sessionLoaded = false;
let protectedPrimary = false;
let protectedBackup = false;
let trustedGeneration = 0;
let newerCopyBlocked = false;
let newerCopyError: string | null = null;

/**
 * Drop all write protection derived from earlier slot reads. For
 * the explicit user-confirmed path that discards an unreadable
 * catalog and starts over: after this call the next save writes
 * both slots again. Loads and saves in the normal flow never call
 * this.
 */
export function clearCatalogWriteProtection(): void {
  protectedPrimary = false;
  protectedBackup = false;
  newerCopyBlocked = false;
  newerCopyError = null;
  sessionLoaded = false;
}

export async function loadCatalogDetailed(): Promise<LoadedCatalog> {
  // Both slots are read independently: a newer backup must be able
  // to win over an older primary, and one slot's read failure must
  // not discard the other slot's result.
  const [primaryRead, backupRead] = await Promise.all([
    readSlot(CATALOG_KEY),
    readSlot(CATALOG_BACKUP_KEY),
  ]);
  const primary = decodeSlot(primaryRead);
  const backup = decodeSlot(backupRead);

  let source: CatalogLoadSource = 'none';
  let chosen: SlotData | null = null;
  if (primary.valid && backup.valid) {
    // Newest generation wins; at equal generation a
    // checksum-valid copy outranks an untagged one; a remaining
    // tie goes to the primary (a normal save writes one payload
    // to both slots, so equal tags mean equal data).
    if (isOlder(primary, backup)) {
      source = 'backup';
      chosen = backup;
    } else {
      source = 'primary';
      chosen = primary;
    }
  } else if (primary.valid) {
    source = 'primary';
    chosen = primary;
  } else if (backup.valid) {
    source = 'backup';
    chosen = backup;
  }

  const slotsDisagree =
    primary.valid &&
    backup.valid &&
    (primary.generation ?? 0) === (backup.generation ?? 0) &&
    primary.checksummed === backup.checksummed &&
    JSON.stringify(primary.catalog) !== JSON.stringify(backup.catalog);

  // Preserve each unreadable slot copy for inspection. A corrupt
  // slot is only refilled from the winning copy below when its
  // contents were preserved here.
  let quarantined = false;
  let primaryPreserved = !primary.corrupt;
  let backupPreserved = !backup.corrupt;
  const primaryText = primaryRead.text;
  if (primary.corrupt && primaryText) {
    const outcome = await quarantineSlot(primaryText, CATALOG_CORRUPT_KEY);
    primaryPreserved = outcome !== 'failed';
    quarantined = quarantined || outcome === 'written';
  }
  const backupText = backupRead.text;
  if (backup.corrupt && backupText) {
    const outcome = await quarantineSlot(backupText, CATALOG_BACKUP_CORRUPT_KEY);
    backupPreserved = outcome !== 'failed';
    quarantined = quarantined || outcome === 'written';
  }

  // A repaired load is about to hold a different record set in
  // memory than the winning slot on disk; preserve that slot's raw
  // pre-repair JSON so a later save cannot erase the only original.
  let repairedPreserved = true;
  if (chosen?.repaired && chosen.read.text) {
    const outcome = await quarantineSlot(
      chosen.read.text,
      chosen === primary ? CATALOG_REPAIRED_KEY : CATALOG_BACKUP_REPAIRED_KEY,
    );
    repairedPreserved = outcome !== 'failed';
    quarantined = quarantined || outcome === 'written';
  }

  // Equal-generation divergent copies: preserve the slot whose copy
  // is not loaded so its unique records survive later saves.
  let divergentPreserved = true;
  if (slotsDisagree) {
    const losing = source === 'primary' ? backup : primary;
    if (losing.read.text) {
      const outcome = await quarantineSlot(
        losing.read.text,
        losing === primary ? CATALOG_DIVERGENT_KEY : CATALOG_BACKUP_DIVERGENT_KEY,
      );
      divergentPreserved = outcome !== 'failed';
      quarantined = quarantined || outcome === 'written';
    }
  }

  // Refill the losing slot from the winning copy when that slot was
  // read successfully, is known to be missing, corrupt (and safely
  // quarantined) or older, and is not an equal-trust divergent
  // copy. A slot that could not be read is left alone: its
  // unreadable content may be newer than the copy that was loaded.
  const chosenText = chosen?.read.text ?? null;
  if (chosen && chosenText && !slotsDisagree) {
    const other = source === 'primary' ? backup : primary;
    const otherPreserved = source === 'primary' ? backupPreserved : primaryPreserved;
    if (!other.read.readFailed && otherPreserved && isOlder(other, chosen)) {
      try {
        await AsyncStorage.setItem(other.read.key, chosenText);
      } catch {
        // Repair is best-effort; the loaded catalog stays authoritative.
      }
    }
  }

  const primaryReadFailed = primaryRead.readFailed;
  const backupReadFailed = backupRead.readFailed;
  const anyCorrupt = primary.corrupt || backup.corrupt;
  const status: CatalogLoadStatus = chosen
    ? 'ok'
    : anyCorrupt
      ? 'corrupt'
      : primaryReadFailed || backupReadFailed
        ? 'read-failed'
        : 'missing';

  // Seed the session state used by saves: slot generations, which
  // slots were unreadable or hold unpreserved corrupt contents,
  // and the newest trusted generation.
  sessionLoaded = true;
  protectedPrimary = primaryReadFailed || (primary.corrupt && !primaryPreserved);
  protectedBackup = backupReadFailed || (backup.corrupt && !backupPreserved);
  trustedGeneration = Math.max(
    primary.valid ? primary.generation ?? 0 : 0,
    backup.valid ? backup.generation ?? 0 : 0,
  );
  lastIssuedGeneration = Math.max(lastIssuedGeneration, trustedGeneration);
  newerCopyBlocked = !repairedPreserved || !divergentPreserved;
  newerCopyError = !repairedPreserved
    ? 'The pre-repair catalog copy could not be preserved; refusing to overwrite it.'
    : !divergentPreserved
      ? 'The divergent catalog slot could not be preserved; refusing to overwrite it.'
      : null;

  return {
    catalog: chosen ? chosen.catalog : emptyCatalog(),
    corrupt: chosen ? primary.corrupt : anyCorrupt,
    primaryCorrupt: primary.corrupt,
    backupCorrupt: backup.corrupt,
    repaired: chosen ? chosen.repaired : primary.repaired || backup.repaired,
    slotsDisagree,
    ...(slotsDisagree ? { divergentPreserved } : {}),
    ...(chosen?.repaired ? { repairedPreserved } : {}),
    recoveredFromBackup: source === 'backup',
    quarantined,
    primaryPreserved,
    backupPreserved,
    status,
    source,
    readFailed: primaryReadFailed || backupReadFailed,
    primaryReadFailed,
    backupReadFailed,
    generation: chosen ? chosen.generation : null,
    error: primaryRead.error ?? backupRead.error,
  };
}

export async function loadCatalog(): Promise<Catalog> {
  return (await loadCatalogDetailed()).catalog;
}

// Generations are issued in-process monotonically and seeded from
// the stored slots, so a later save always out-ranks every payload
// already on disk even within one wall-clock millisecond or after
// the device clock moves backwards.
let lastIssuedGeneration = 0;

function nextGeneration(existingMax: number): number {
  const generation = Math.max(lastIssuedGeneration + 1, existingMax + 1, Date.now());
  lastIssuedGeneration = generation;
  return generation;
}

interface SaveAttempt {
  result: SaveCatalogResult;
  firstError: unknown;
}

function blockedSaveAttempt(): SaveAttempt {
  const error = new Error(newerCopyError ?? NEWER_COPY_ERROR);
  return {
    result: {
      ok: false,
      generation: lastIssuedGeneration,
      primaryWritten: false,
      backupWritten: false,
      error: error.message,
    },
    firstError: error,
  };
}

async function saveCatalogAttempt(catalog: Catalog): Promise<SaveAttempt> {
  if (newerCopyBlocked) return blockedSaveAttempt();

  let baseMax = trustedGeneration;
  const skipPrimary = { value: false };
  const skipBackup = { value: false };
  let firstError: unknown = null;
  let hasError = false;
  const noteError = (error: unknown): void => {
    if (!hasError) {
      hasError = true;
      firstError = error;
    }
  };

  if (!sessionLoaded) {
    // No load this session: read both slots to seed the
    // generation and to learn which slots are writable. An
    // unreadable slot is not written (its contents are unknown);
    // a corrupt slot is quarantined first and only written once
    // its contents are preserved.
    const [primaryRead, backupRead] = await Promise.all([
      readSlot(CATALOG_KEY),
      readSlot(CATALOG_BACKUP_KEY),
    ]);
    for (const [read, skip, corruptKey] of [
      [primaryRead, skipPrimary, CATALOG_CORRUPT_KEY],
      [backupRead, skipBackup, CATALOG_BACKUP_CORRUPT_KEY],
    ] as const) {
      if (read.readFailed) {
        skip.value = true;
        noteError(new Error(read.error ?? 'catalog slot unreadable'));
      } else if (read.text) {
        const slot = decodeSlot(read);
        if (slot.corrupt) {
          const outcome = await quarantineSlot(read.text, corruptKey);
          if (outcome === 'failed') {
            skip.value = true;
            noteError(new Error('catalog slot is corrupt and could not be preserved'));
          }
        } else {
          baseMax = Math.max(baseMax, slot.generation ?? 0);
        }
      }
    }
    protectedPrimary = skipPrimary.value;
    protectedBackup = skipBackup.value;
    trustedGeneration = Math.max(trustedGeneration, baseMax);
    sessionLoaded = true;
  } else {
    // Slots read cleanly at load are rewritten from session state
    // without re-reading them (this session is the only writer).
    // Protected slots are re-read now and decoded: still unreadable
    // stays unwritten; corrupt contents are quarantined and the
    // slot stays unwritten until preservation succeeds; a valid
    // copy that is not newer becomes writable; a valid newer copy
    // refuses the whole save, since the in-memory catalog predates
    // that copy. Decoding (rather than trusting a generation tag
    // alone) keeps a corrupt payload with a large tag from blocking
    // every save or being overwritten unpreserved.
    const recheck = async (
      key: string,
      corruptKey: string,
      isProtected: () => boolean,
      clearProtected: () => void,
      skip: { value: boolean },
    ): Promise<boolean> => {
      if (!isProtected()) return true;
      const read = await readSlot(key);
      if (read.readFailed) {
        skip.value = true;
        noteError(new Error(read.error ?? 'catalog slot unreadable'));
        return true;
      }
      if (!read.text) {
        clearProtected();
        return true;
      }
      const slot = decodeSlot(read);
      if (slot.corrupt) {
        const outcome = await quarantineSlot(read.text, corruptKey);
        if (outcome === 'failed') {
          skip.value = true;
          noteError(new Error('catalog slot is corrupt and could not be preserved'));
          return true;
        }
        clearProtected();
        return true;
      }
      const slotGeneration = slot.generation ?? 0;
      if (slotGeneration > Math.max(trustedGeneration, lastIssuedGeneration)) {
        trustedGeneration = slotGeneration;
        lastIssuedGeneration = Math.max(lastIssuedGeneration, slotGeneration);
        newerCopyBlocked = true;
        newerCopyError = NEWER_COPY_ERROR;
        return false;
      }
      clearProtected();
      baseMax = Math.max(baseMax, slotGeneration);
      return true;
    };
    const primaryOk = await recheck(
      CATALOG_KEY,
      CATALOG_CORRUPT_KEY,
      () => protectedPrimary,
      () => {
        protectedPrimary = false;
      },
      skipPrimary,
    );
    if (!primaryOk) return blockedSaveAttempt();
    const backupOk = await recheck(
      CATALOG_BACKUP_KEY,
      CATALOG_BACKUP_CORRUPT_KEY,
      () => protectedBackup,
      () => {
        protectedBackup = false;
      },
      skipBackup,
    );
    if (!backupOk) return blockedSaveAttempt();
  }

  const generation = nextGeneration(baseMax);
  const text = encodeCatalogPayload(catalog, generation);
  if (text.length > MAX_CATALOG_WRITE_CHARS) {
    noteError(new Error('catalog payload exceeds the size limit'));
    return {
      result: { ok: false, generation, primaryWritten: false, backupWritten: false, error: errorMessage(firstError) },
      firstError,
    };
  }

  let primaryWritten = false;
  let backupWritten = false;
  // The two slot writes are independent; issuing them together cuts
  // the storage round-trips per save in half. Primary is still called
  // first so error reporting order stays unchanged.
  const primaryWrite = skipPrimary.value
    ? Promise.resolve()
    : AsyncStorage.setItem(CATALOG_KEY, text).then(
        () => {
          primaryWritten = true;
        },
        (error: unknown) => {
          noteError(error);
        },
      );
  const backupWrite = skipBackup.value
    ? Promise.resolve()
    : AsyncStorage.setItem(CATALOG_BACKUP_KEY, text).then(
        () => {
          backupWritten = true;
        },
        (error: unknown) => {
          noteError(error);
        },
      );
  await Promise.all([primaryWrite, backupWrite]);
  if (primaryWritten || backupWritten) {
    trustedGeneration = Math.max(trustedGeneration, generation);
  }
  return {
    result: {
      ok: primaryWritten && backupWritten,
      generation,
      primaryWritten,
      backupWritten,
      error: hasError ? errorMessage(firstError) : null,
    },
    firstError,
  };
}

// Saves are serialized in call order: a direct save cannot
// interleave its slot writes with a queued save of a different
// snapshot. Each attempt fully settles before the next begins.
let saveWriteChain: Promise<void> = Promise.resolve();

function enqueueSaveAttempt(catalog: Catalog): Promise<SaveAttempt> {
  const run = saveWriteChain.then(() => saveCatalogAttempt(catalog));
  saveWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Persist the catalog to both slots, reporting the outcome without throwing. */
export async function saveCatalogDetailed(catalog: Catalog): Promise<SaveCatalogResult> {
  return (await enqueueSaveAttempt(catalog)).result;
}

/**
 * Persist the catalog to both slots. Rejects when a write fails: if
 * the primary write fails, the backup slot is attempted on its own
 * and the primary error is then thrown.
 */
export async function saveCatalog(catalog: Catalog): Promise<void> {
  const { result, firstError } = await enqueueSaveAttempt(catalog);
  if (!result.ok) throw firstError ?? new Error('Failed to save the catalog.');
}
