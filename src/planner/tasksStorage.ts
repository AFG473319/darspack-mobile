// Task-store persistence (AsyncStorage), mirroring the catalog
// storage: failures must never crash startup. Loads report their
// outcome instead of silently returning an empty store — a missing
// key is a legitimate empty store, while a corrupt value or a
// failed read is reported so callers do not overwrite real tasks
// with defaults. Saves report failure instead of throwing, so
// fire-and-forget callers stay safe while callers that care can
// check the result.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseTaskStore, serializeTaskStore, type TaskStore } from './tasks';

export const TASKS_KEY = 'darspack.tasks.v1';

/** No stored value: a legitimately empty store. */
export type TaskStoreLoadStatus = 'ok' | 'missing' | 'corrupt' | 'read-failed';

export interface LoadedTaskStore {
  store: TaskStore;
  status: TaskStoreLoadStatus;
  /** True when a stored value was present but did not parse. */
  corrupt: boolean;
  readFailed: boolean;
  /** Message of the read failure, if any. */
  error: string | null;
}

export interface SaveTaskStoreResult {
  ok: boolean;
  /** Message of the write failure, if any. */
  error: string | null;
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

/**
 * Parse a stored value and say whether it was corrupt at the
 * document level. Individual malformed entries stay tolerated,
 * exactly as in parseTaskStore.
 */
function parseTaskStoreDetailed(text: string | null): { store: TaskStore; corrupt: boolean } {
  if (!text) return { store: emptyStore(), corrupt: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { store: emptyStore(), corrupt: true };
  }
  if (!isRecord(raw) || !Array.isArray(raw.tasks)) return { store: emptyStore(), corrupt: true };
  return { store: parseTaskStore(text), corrupt: false };
}

export async function loadTaskStoreDetailed(): Promise<LoadedTaskStore> {
  let text: string | null;
  try {
    text = await AsyncStorage.getItem(TASKS_KEY);
  } catch (error) {
    return {
      store: emptyStore(),
      status: 'read-failed',
      corrupt: false,
      readFailed: true,
      error: errorMessage(error),
    };
  }
  if (text === null) {
    return { store: emptyStore(), status: 'missing', corrupt: false, readFailed: false, error: null };
  }
  const parsed = parseTaskStoreDetailed(text);
  return {
    store: parsed.store,
    status: parsed.corrupt ? 'corrupt' : 'ok',
    corrupt: parsed.corrupt,
    readFailed: false,
    error: null,
  };
}

export async function loadTaskStore(): Promise<TaskStore> {
  return (await loadTaskStoreDetailed()).store;
}

// Saves share one key, so concurrent fire-and-forget callers must not
// race: an older snapshot finishing after a newer one would rewind the
// stored tasks. Serialize writes in call order.
let saveChain: Promise<void> = Promise.resolve();

export function saveTaskStoreDetailed(store: TaskStore): Promise<SaveTaskStoreResult> {
  const run = saveChain.then(async (): Promise<SaveTaskStoreResult> => {
    try {
      await AsyncStorage.setItem(TASKS_KEY, serializeTaskStore(store));
      return { ok: true, error: null };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
  saveChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function saveTaskStore(store: TaskStore): Promise<boolean> {
  return (await saveTaskStoreDetailed(store)).ok;
}
