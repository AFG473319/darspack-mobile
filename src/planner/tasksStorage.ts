// Task-store persistence (AsyncStorage) with the same two-slot,
// generation + checksum model as the catalog: a corrupt or oversized
// primary slot can be recovered from the backup copy, and neither
// load nor save silently discards user data. Before a slot that holds
// unreadable, corrupt or divergent contents is overwritten, that raw
// text is quarantined (with bounded archive history) so a later save
// never destroys the only copy of a task. Saves serialize in call
// order and report failures instead of throwing.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { storagePayloadChecksum } from '../core/storageChecksum';
import { quarantineText, snapshotRawValues } from '../core/storageQuarantine';
import { parseTaskStoreResult, serializeTaskStore, type TaskStore } from './tasks';

export const TASKS_KEY = 'darspack.tasks.v1';
export const TASKS_BACKUP_KEY = 'darspack.tasks.v1.backup';
export const TASKS_CORRUPT_KEY = 'darspack.tasks.v1.corrupt';
export const TASKS_BACKUP_CORRUPT_KEY = 'darspack.tasks.v1.backup.corrupt';
export const TASKS_DIVERGENT_KEY = 'darspack.tasks.v1.divergent';
export const TASKS_BACKUP_DIVERGENT_KEY = 'darspack.tasks.v1.backup.divergent';
export const TASKS_REPAIRED_KEY = 'darspack.tasks.v1.repaired';
export const TASKS_BACKUP_REPAIRED_KEY = 'darspack.tasks.v1.backup.repaired';

/** Ceiling for a stored value read; larger values are treated as corrupt. */
export const MAX_TASKS_PAYLOAD_CHARS = 4 * 1024 * 1024;
/**
 * Ceiling for a value written by the app: below the Android SQLite
 * CursorWindow limit so saved payloads remain readable through
 * AsyncStorage on Android.
 */
export const MAX_TASKS_WRITE_CHARS = 1_500_000;

/** No stored value: a legitimately empty store. */
export type TaskStoreLoadStatus = 'ok' | 'missing' | 'corrupt' | 'read-failed';
export type TaskStoreLoadSource = 'primary' | 'backup' | 'none';

export interface LoadedTaskStore {
  store: TaskStore;
  status: TaskStoreLoadStatus;
  /** True when no valid copy could be loaded because of corruption. */
  corrupt: boolean;
  readFailed: boolean;
  /** Message of the first read failure, if any. */
  error: string | null;
  source: TaskStoreLoadSource;
  recoveredFromBackup: boolean;
  primaryCorrupt: boolean;
  backupCorrupt: boolean;
  /** True when malformed entries were dropped from the loaded copy. */
  repaired: boolean;
  /** True when a divergent same-generation slot was present at load. */
  slotsDisagree: boolean;
  /** True when a corrupt slot copy was newly quarantined by this load. */
  quarantined: boolean;
}

export interface SaveTaskStoreResult {
  ok: boolean;
  /** True only when both slots were written. */
  primaryWritten?: boolean;
  backupWritten?: boolean;
  /** Message of the write failure, if any. */
  error: string | null;
}

const GENERATION_FIELD = 'storageGen';
const CHECKSUM_FIELD = 'storageChecksum';

let lastIssuedGeneration = 0;

function nextGeneration(floor = 0): number {
  lastIssuedGeneration = Math.max(lastIssuedGeneration, floor) + 1;
  return lastIssuedGeneration;
}

function emptyStore(): TaskStore {
  return { tasks: [], nextId: 1 };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checksumState(raw: unknown, generation: number): 'valid' | 'mismatch' | 'absent' {
  if (!isRecord(raw)) return 'absent';
  const sum = raw[CHECKSUM_FIELD];
  if (typeof sum !== 'string') return 'absent';
  const core = JSON.stringify({ tasks: raw.tasks, nextId: raw.nextId, [GENERATION_FIELD]: generation });
  return storagePayloadChecksum(core) === sum ? 'valid' : 'mismatch';
}

function generationOfValue(raw: unknown): number {
  if (!isRecord(raw)) return 0;
  const gen = raw[GENERATION_FIELD];
  return typeof gen === 'number' && Number.isFinite(gen) ? Math.max(0, Math.trunc(gen)) : 0;
}

export function encodeTaskStorePayload(store: TaskStore, generation: number): string {
  return JSON.stringify({
    tasks: store.tasks,
    nextId: store.nextId,
    [GENERATION_FIELD]: generation,
    [CHECKSUM_FIELD]: storagePayloadChecksum(
      JSON.stringify({ tasks: store.tasks, nextId: store.nextId, [GENERATION_FIELD]: generation }),
    ),
  });
}

interface SlotRead {
  key: string;
  text: string | null;
  readFailed: boolean;
  error: string | null;
}

async function readSlot(key: string): Promise<SlotRead> {
  try {
    return { key, text: await AsyncStorage.getItem(key), readFailed: false, error: null };
  } catch (error) {
    return { key, text: null, readFailed: true, error: errorMessage(error) };
  }
}

interface SlotData {
  read: SlotRead;
  corruptKey: string;
  corrupt: boolean;
  valid: boolean;
  generation: number | null;
  checksummed: boolean;
  store: TaskStore;
  repaired: boolean;
}

function decodeSlot(read: SlotRead, corruptKey: string): SlotData {
  const text = read.text;
  const base = { read, corruptKey, generation: null, checksummed: false, store: emptyStore(), repaired: false };
  if (read.readFailed || !text) return { ...base, corrupt: false, valid: false };
  if (text.length > MAX_TASKS_PAYLOAD_CHARS) return { ...base, corrupt: true, valid: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ...base, corrupt: true, valid: false };
  }
  const generation = generationOfValue(raw);
  const sumState = checksumState(raw, generation);
  const parsed = parseTaskStoreResult(text);
  if (
    parsed.corrupt ||
    sumState === 'mismatch' ||
    (generation > 0 && sumState === 'absent')
  ) {
    return { ...base, corrupt: true, valid: false };
  }
  return {
    ...base,
    corrupt: false,
    valid: true,
    generation,
    checksummed: sumState === 'valid',
    store: parsed.store,
    repaired: parsed.repaired,
  };
}

/** True when `candidate` loses to `chosen` on generation/checksum trust. */
function isOlder(candidate: SlotData, chosen: SlotData): boolean {
  const candidateGen = candidate.generation ?? 0;
  const chosenGen = chosen.generation ?? 0;
  if (candidateGen !== chosenGen) return candidateGen < chosenGen;
  return !candidate.checksummed && chosen.checksummed;
}

function sameStore(a: TaskStore, b: TaskStore): boolean {
  return serializeTaskStore(a) === serializeTaskStore(b);
}

export async function loadTaskStoreDetailed(): Promise<LoadedTaskStore> {
  const [primaryRead, backupRead] = await Promise.all([
    readSlot(TASKS_KEY),
    readSlot(TASKS_BACKUP_KEY),
  ]);
  const primary = decodeSlot(primaryRead, TASKS_CORRUPT_KEY);
  const backup = decodeSlot(backupRead, TASKS_BACKUP_CORRUPT_KEY);

  let quarantined = false;
  for (const slot of [primary, backup]) {
    if (slot.corrupt && slot.read.text) {
      const outcome = await quarantineText(slot.read.text, slot.corruptKey);
      quarantined = quarantined || outcome === 'written';
    }
  }

  const candidates = [primary, backup].filter((slot) => slot.valid);
  let chosen: SlotData | null = null;
  if (candidates.length > 0) {
    chosen = candidates.reduce((best, slot) => (isOlder(slot, best) ? best : slot));
  }

  let slotsDisagree = false;
  let divergentSlot: SlotData | null = null;
  if (chosen) {
    const other = chosen === primary ? backup : primary;
    if (
      other.valid &&
      (other.generation ?? 0) === (chosen.generation ?? 0) &&
      !sameStore(other.store, chosen.store)
    ) {
      slotsDisagree = true;
      divergentSlot = other;
    }
  }

  if (divergentSlot?.read.text) {
    const divergentKey =
      divergentSlot === primary ? TASKS_DIVERGENT_KEY : TASKS_BACKUP_DIVERGENT_KEY;
    const outcome = await quarantineText(divergentSlot.read.text, divergentKey);
    quarantined = quarantined || outcome === 'written';
  }

  if (chosen) {
    lastIssuedGeneration = Math.max(lastIssuedGeneration, chosen.generation ?? 0);
    if (chosen.repaired && chosen.read.text) {
      const repairedKey = chosen === primary ? TASKS_REPAIRED_KEY : TASKS_BACKUP_REPAIRED_KEY;
      const outcome = await quarantineText(chosen.read.text, repairedKey);
      quarantined = quarantined || outcome === 'written';
    }
    const anyReadFailed = primary.read.readFailed || backup.read.readFailed;
    return {
      store: chosen.store,
      status: 'ok',
      corrupt: false,
      readFailed: anyReadFailed,
      error: primary.read.error ?? backup.read.error,
      source: chosen === primary ? 'primary' : 'backup',
      recoveredFromBackup: chosen === backup,
      primaryCorrupt: primary.corrupt,
      backupCorrupt: backup.corrupt,
      repaired: chosen.repaired,
      slotsDisagree,
      quarantined,
    };
  }

  const anyReadFailed = primary.read.readFailed || backup.read.readFailed;
  return {
    store: emptyStore(),
    status: anyReadFailed ? 'read-failed' : primary.corrupt || backup.corrupt ? 'corrupt' : 'missing',
    corrupt: !anyReadFailed && (primary.corrupt || backup.corrupt),
    readFailed: anyReadFailed,
    error: primary.read.error ?? backup.read.error,
    source: 'none',
    recoveredFromBackup: false,
    primaryCorrupt: primary.corrupt,
    backupCorrupt: backup.corrupt,
    repaired: false,
    slotsDisagree,
    quarantined,
  };
}

export async function loadTaskStore(): Promise<TaskStore> {
  return (await loadTaskStoreDetailed()).store;
}

async function writeSlotIfSafe(
  slot: SlotData,
): Promise<{ written: boolean; error: string | null }> {
  if (slot.read.readFailed) {
    return { written: false, error: slot.read.error ?? 'task slot could not be read before save' };
  }
  if (slot.corrupt && slot.read.text) {
    const outcome = await quarantineText(slot.read.text, slot.corruptKey);
    if (outcome === 'failed') {
      return { written: false, error: 'corrupt task slot could not be preserved before overwrite' };
    }
  }
  return { written: true, error: null };
}

// Saves share two slots, so concurrent fire-and-forget callers must
// not race: an older snapshot finishing after a newer one would rewind
// the stored tasks. Serialize writes in call order.
let saveChain: Promise<void> = Promise.resolve();

async function saveTaskStoreNow(store: TaskStore): Promise<SaveTaskStoreResult> {
  const [primaryRead, backupRead] = await Promise.all([
    readSlot(TASKS_KEY),
    readSlot(TASKS_BACKUP_KEY),
  ]);
  const primary = decodeSlot(primaryRead, TASKS_CORRUPT_KEY);
  const backup = decodeSlot(backupRead, TASKS_BACKUP_CORRUPT_KEY);
  const floor = Math.max(primary.generation ?? 0, backup.generation ?? 0);
  const generation = nextGeneration(floor);
  const text = encodeTaskStorePayload(store, generation);
  if (text.length > MAX_TASKS_WRITE_CHARS) {
    return {
      ok: false,
      primaryWritten: false,
      backupWritten: false,
      error: 'task store exceeds the maximum storable size',
    };
  }

  const [primaryCheck, backupCheck] = await Promise.all([
    writeSlotIfSafe(primary),
    writeSlotIfSafe(backup),
  ]);
  let firstError = primaryCheck.error ?? backupCheck.error;

  const writeOne = async (slot: SlotData, safe: boolean): Promise<boolean> => {
    if (!safe) return false;
    try {
      await AsyncStorage.setItem(slot.read.key, text);
      return true;
    } catch (error) {
      firstError = firstError ?? errorMessage(error);
      return false;
    }
  };

  const primaryWritten = await writeOne(primary, primaryCheck.written);
  const backupWritten = await writeOne(backup, backupCheck.written);
  const ok = primaryWritten && backupWritten;
  return { ok, primaryWritten, backupWritten, error: ok ? null : firstError ?? 'task save failed' };
}

export function saveTaskStoreDetailed(store: TaskStore): Promise<SaveTaskStoreResult> {
  const run = saveChain.then(
    () => saveTaskStoreNow(store),
    () => saveTaskStoreNow(store),
  );
  saveChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function saveTaskStore(store: TaskStore): Promise<boolean> {
  return (await saveTaskStoreDetailed(store)).ok;
}

/**
 * Snapshot whatever raw bytes currently sit in the two task slots
 * into unique archive keys before a recovery/restore replaces them.
 * Returns false when a snapshot write failed.
 */
export function snapshotTaskStoreRaw(keyPrefix: string): Promise<boolean> {
  return (async () => {
    const [primary, backup] = await Promise.all([
      readSlot(TASKS_KEY),
      readSlot(TASKS_BACKUP_KEY),
    ]);
    return snapshotRawValues([primary.text, backup.text], keyPrefix);
  })();
}
