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
// reports the same outcome without throwing. Load state is kept
// for the session: a slot that could not be read at load is
// re-read before the next save and is never overwritten blindly,
// and a save is refused outright when that re-read shows a newer
// generation than the loaded copy (the unread slot may hold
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

/**
 * Hard ceiling for one stored catalog payload. Payloads in either
 * slot above this size are treated as corrupt on load and refused
 * on save, so a damaged or runaway value can neither be parsed as
 * the library nor amplified into both slots.
 */
export const MAX_CATALOG_PAYLOAD_CHARS = 16 * 1024 * 1024;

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
  recoveredFromBackup: boolean;
  /** True when a corrupt slot copy was newly quarantined by this load. */
  quarantined: boolean;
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

/** Generation tag of a stored payload; untagged legacy payloads count as 0. */
function extractGeneration(text: string): number {
  try {
    const raw: unknown = JSON.parse(text);
    if (isRecord(raw)) {
      const gen = raw[GENERATION_FIELD];
      if (typeof gen === 'number' && Number.isFinite(gen)) return Math.max(0, Math.trunc(gen));
    }
  } catch {
    // Unparseable text carries no generation.
  }
  return 0;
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
  const core = payloadCore(catalog.files, catalog.nextId, generation);
  const sum = catalogChecksum(core);
  return JSON.stringify({
    files: catalog.files,
    nextId: catalog.nextId,
    [GENERATION_FIELD]: generation,
    [CHECKSUM_FIELD]: sum,
  });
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
  if (parsed.corrupt || sumState === 'mismatch') {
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

/**
 * Preserve one corrupt slot's text in its quarantine key. Returns
 * true when the text is preserved after the call (already stored
 * verbatim, or written now), false when preservation failed — in
 * which case the caller must not overwrite the corrupt slot.
 * A distinct later corruption replaces the preserved copy: the
 * newest unreadable payload is the one worth keeping.
 */
async function quarantineSlot(text: string, corruptKey: string): Promise<'written' | 'already' | 'failed'> {
  try {
    const existing = await AsyncStorage.getItem(corruptKey);
    if (existing === text) return 'already';
    await AsyncStorage.setItem(corruptKey, text);
    return 'written';
  } catch {
    return 'failed';
  }
}

// Session load state (see the module header). `protected*` slots
// could not be read at load; their contents are unknown and may be
// newer than the loaded copy, so saves re-read them first and
// never write them blindly. `trustedGeneration` is the newest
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
  // slots were unreadable, and the newest trusted generation.
  sessionLoaded = true;
  protectedPrimary = primaryReadFailed;
  protectedBackup = backupReadFailed;
  trustedGeneration = Math.max(
    primary.valid ? primary.generation ?? 0 : 0,
    backup.valid ? backup.generation ?? 0 : 0,
  );
  lastIssuedGeneration = Math.max(lastIssuedGeneration, trustedGeneration);
  newerCopyBlocked = false;
  newerCopyError = null;

  return {
    catalog: chosen ? chosen.catalog : emptyCatalog(),
    corrupt: chosen ? primary.corrupt : anyCorrupt,
    primaryCorrupt: primary.corrupt,
    backupCorrupt: backup.corrupt,
    repaired: chosen ? chosen.repaired : primary.repaired || backup.repaired,
    slotsDisagree,
    recoveredFromBackup: source === 'backup',
    quarantined,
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
    // generation and to learn which slots are readable at all.
    // An unreadable slot is not written (its contents are unknown).
    const [primaryRead, backupRead] = await Promise.all([
      readSlot(CATALOG_KEY),
      readSlot(CATALOG_BACKUP_KEY),
    ]);
    for (const [read, skip] of [
      [primaryRead, skipPrimary],
      [backupRead, skipBackup],
    ] as const) {
      if (read.readFailed) {
        skip.value = true;
        noteError(new Error(read.error ?? 'catalog slot unreadable'));
      } else if (read.text) {
        baseMax = Math.max(baseMax, extractGeneration(read.text));
      }
    }
    protectedPrimary = skipPrimary.value;
    protectedBackup = skipBackup.value;
    trustedGeneration = Math.max(trustedGeneration, baseMax);
    sessionLoaded = true;
  } else {
    // Slots read cleanly at load are rewritten from session state
    // without re-reading them (this session is the only writer).
    // Slots that were unreadable at load are re-read now: still
    // unreadable stays unwritten; readable and not newer becomes
    // writable; readable and newer refuses the whole save, since
    // the in-memory catalog predates that copy.
    const recheck = async (
      key: string,
      isProtected: () => boolean,
      clearProtected: () => void,
      skip: { value: boolean },
    ): Promise<boolean> => {
      if (!isProtected()) return true;
      const read = await readSlot(key);
      if (read.readFailed || (read.text !== null && read.text.length > MAX_CATALOG_PAYLOAD_CHARS)) {
        skip.value = true;
        noteError(new Error(read.error ?? 'catalog slot unreadable'));
        return true;
      }
      const slotGeneration = read.text ? extractGeneration(read.text) : 0;
      if (read.text && slotGeneration > Math.max(trustedGeneration, lastIssuedGeneration)) {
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
      () => protectedPrimary,
      () => {
        protectedPrimary = false;
      },
      skipPrimary,
    );
    if (!primaryOk) return blockedSaveAttempt();
    const backupOk = await recheck(
      CATALOG_BACKUP_KEY,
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
  if (text.length > MAX_CATALOG_PAYLOAD_CHARS) {
    noteError(new Error('catalog payload exceeds the size limit'));
    return {
      result: { ok: false, generation, primaryWritten: false, backupWritten: false, error: errorMessage(firstError) },
      firstError,
    };
  }

  let primaryWritten = false;
  let backupWritten = false;
  if (!skipPrimary.value) {
    try {
      await AsyncStorage.setItem(CATALOG_KEY, text);
      primaryWritten = true;
    } catch (error) {
      noteError(error);
    }
  }
  if (!skipBackup.value) {
    try {
      await AsyncStorage.setItem(CATALOG_BACKUP_KEY, text);
      backupWritten = true;
    } catch (error) {
      noteError(error);
    }
  }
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

/** Persist the catalog to both slots, reporting the outcome without throwing. */
export async function saveCatalogDetailed(catalog: Catalog): Promise<SaveCatalogResult> {
  return (await saveCatalogAttempt(catalog)).result;
}

/**
 * Persist the catalog to both slots. Rejects when a write fails: if
 * the primary write fails, the backup slot is attempted on its own
 * and the primary error is then thrown.
 */
export async function saveCatalog(catalog: Catalog): Promise<void> {
  const { result, firstError } = await saveCatalogAttempt(catalog);
  if (!result.ok) throw firstError ?? new Error('Failed to save the catalog.');
}
