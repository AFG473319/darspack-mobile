// Catalog persistence (AsyncStorage). Loads never throw: the
// outcome is reported in the result instead. A missing store reads
// as an empty library with status 'missing'; corrupt data, slot
// read failures and backup recovery are reported explicitly rather
// than masquerading as an authoritative empty library. A corrupt
// primary copy is quarantined verbatim (once) before falling back
// to the backup slot.
//
// Every save writes the same generation-tagged payload to the
// primary and backup slots, so a save whose primary write fails but
// whose backup write succeeds is still the newest copy on the next
// load. The tag sits beside the legacy { files, nextId } fields:
// payloads written before tagging existed still parse (they count
// as generation 0) and older builds can still read tagged payloads.
// On load the newest valid copy wins, and a slot known to hold
// missing, corrupt or older-generation data is refilled from the
// winning copy on a best-effort basis. A slot whose read failed is
// never overwritten blindly, since the unreadable copy may be the
// newer one.
//
// Saves reject on failure so callers can surface a failed save
// instead of believing the catalog was stored; saveCatalogDetailed
// reports the same outcome without throwing.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseCatalogDetailed, type Catalog } from './catalog';

export const CATALOG_KEY = 'darspack.catalog.v1';
export const CATALOG_BACKUP_KEY = 'darspack.catalog.v1.backup';
export const CATALOG_CORRUPT_KEY = 'darspack.catalog.v1.corrupt';

/** No stored value in either slot: a legitimately empty library. */
export type CatalogLoadStatus = 'ok' | 'missing' | 'corrupt' | 'read-failed';

export type CatalogLoadSource = 'primary' | 'backup' | 'none';

export interface LoadedCatalog {
  catalog: Catalog;
  /**
   * True when the primary slot held present-but-unparseable data.
   * When no valid copy could be loaded at all, true when a slot
   * held present-but-unparseable data.
   */
  corrupt: boolean;
  recoveredFromBackup: boolean;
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function emptyCatalog(): Catalog {
  return { files: [], nextId: 1 };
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

function encodeCatalogPayload(catalog: Catalog, generation: number): string {
  return JSON.stringify({ files: catalog.files, nextId: catalog.nextId, [GENERATION_FIELD]: generation });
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
  /** A present value that does not parse as a catalog. */
  corrupt: boolean;
  /** A present value that parses as a catalog. */
  valid: boolean;
  /** Generation tag when valid (0 for legacy payloads), otherwise null. */
  generation: number | null;
  catalog: Catalog;
}

function decodeSlot(read: SlotRead): SlotData {
  const text = read.text;
  if (read.readFailed || !text) {
    return { read, corrupt: false, valid: false, generation: null, catalog: emptyCatalog() };
  }
  const parsed = parseCatalogDetailed(text);
  if (parsed.corrupt) {
    return { read, corrupt: true, valid: false, generation: null, catalog: emptyCatalog() };
  }
  return {
    read,
    corrupt: false,
    valid: true,
    generation: extractGeneration(text),
    catalog: parsed.catalog,
  };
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
    // Ties go to the primary: a normal save writes one payload to
    // both slots, so equal generations mean equal data.
    if ((backup.generation ?? 0) > (primary.generation ?? 0)) {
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

  // Preserve the unreadable primary copy for inspection, without ever
  // overwriting a quarantine saved by an earlier load.
  let quarantined = false;
  const primaryText = primaryRead.text;
  if (primary.corrupt && primaryText) {
    try {
      const existing = await AsyncStorage.getItem(CATALOG_CORRUPT_KEY);
      if (!existing) {
        await AsyncStorage.setItem(CATALOG_CORRUPT_KEY, primaryText);
        quarantined = true;
      }
    } catch {
      // Quarantine is best-effort; the backup fallback below still runs.
    }
  }

  // Refill the losing slot from the winning copy when that slot was
  // read successfully and is known to be missing, corrupt or older.
  // A slot that could not be read is left alone: its unreadable
  // content may be newer than the copy that was loaded.
  const chosenText = chosen?.read.text ?? null;
  if (chosen && chosenText) {
    const other = source === 'primary' ? backup : primary;
    const otherGeneration = other.generation ?? -1;
    const chosenGeneration = chosen.generation ?? 0;
    if (!other.read.readFailed && (!other.valid || otherGeneration < chosenGeneration)) {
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

  return {
    catalog: chosen ? chosen.catalog : emptyCatalog(),
    corrupt: chosen ? primary.corrupt : anyCorrupt,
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

async function existingMaxGeneration(): Promise<number> {
  const [primaryRead, backupRead] = await Promise.all([
    readSlot(CATALOG_KEY),
    readSlot(CATALOG_BACKUP_KEY),
  ]);
  let max = 0;
  for (const read of [primaryRead, backupRead]) {
    const text = read.text;
    if (text) max = Math.max(max, extractGeneration(text));
  }
  return max;
}

interface SaveAttempt {
  result: SaveCatalogResult;
  firstError: unknown;
}

async function saveCatalogAttempt(catalog: Catalog): Promise<SaveAttempt> {
  const generation = nextGeneration(await existingMaxGeneration());
  const text = encodeCatalogPayload(catalog, generation);
  let primaryWritten = false;
  let backupWritten = false;
  let firstError: unknown = null;
  let hasError = false;
  try {
    await AsyncStorage.setItem(CATALOG_KEY, text);
    primaryWritten = true;
  } catch (error) {
    hasError = true;
    firstError = error;
  }
  try {
    await AsyncStorage.setItem(CATALOG_BACKUP_KEY, text);
    backupWritten = true;
  } catch (error) {
    if (!hasError) {
      hasError = true;
      firstError = error;
    }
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
