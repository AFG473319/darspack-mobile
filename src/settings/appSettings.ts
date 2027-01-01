// App settings persistence (AsyncStorage): content-detection toggle,
// library root folder, and learned classification hints. Storage
// failures must never crash startup, and they must not silently
// reset every setting: each key is read independently, so a failed
// read falls back to that key's default only, while the detailed
// loaders report which keys failed, which were missing (a legit
// default) and which values were corrupt. Saves report failure by
// returning false instead of throwing.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { serializeStorageWrite } from '../core/storageQueue';
import type { HintVotes } from '../core/suggest';

export const DETECT_KEY = 'darspack.detectFromContent';
export const LIBRARY_URI_KEY = 'darspack.libraryUri';
export const DOWNLOADS_URI_KEY = 'darspack.downloadsUri';
export const BACKUP_URI_KEY = 'darspack.backupUri';
export const HINT_VOTES_KEY = 'darspack.hintVotes';
export const SYNC_ADDRESS_KEY = 'darspack.syncAddress';
export const ONBOARDING_DONE_KEY = 'darspack.onboardingDone';

export interface AppSettings {
  detectFromContent: boolean;
  libraryUri: string | null;
  downloadsUri: string | null;
  /** Folder backup ZIPs are written to, picked on first export. */
  backupUri: string | null;
  /** Last desktop address used for sync (never the PIN). */
  syncAddress: string | null;
  /** The first-launch walkthrough only runs once. */
  onboardingDone: boolean;
}

/** One key whose read failed; the matching field holds its default. */
export interface StorageKeyFailure {
  key: string;
  error: string;
}

/** 'ok' no failures, 'partial' some keys failed, 'read-failed' all of them did. */
export type AppSettingsLoadStatus = 'ok' | 'partial' | 'read-failed';

export interface LoadedAppSettings {
  settings: AppSettings;
  status: AppSettingsLoadStatus;
  readFailed: boolean;
  /** Keys that could not be read, each with the failure message. */
  failures: StorageKeyFailure[];
  /** Keys read successfully with no stored value (defaults apply). */
  missingKeys: string[];
}

/** No stored value: a legitimately empty vote set. */
export type HintVotesLoadStatus = 'ok' | 'missing' | 'corrupt' | 'read-failed';

export interface LoadedHintVotes {
  votes: HintVotes;
  status: HintVotesLoadStatus;
  /** True when a stored value was present but did not parse. */
  corrupt: boolean;
  readFailed: boolean;
  /** Message of the read failure, if any. */
  error: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface KeyRead {
  key: string;
  text: string | null;
  failed: boolean;
  error: string | null;
}

/** Read one key without throwing; a failure is reported, not hidden. */
async function readKey(key: string): Promise<KeyRead> {
  try {
    return { key, text: await AsyncStorage.getItem(key), failed: false, error: null };
  } catch (error) {
    return { key, text: null, failed: true, error: errorMessage(error) };
  }
}

export async function loadAppSettingsDetailed(): Promise<LoadedAppSettings> {
  const keys = [DETECT_KEY, LIBRARY_URI_KEY, DOWNLOADS_URI_KEY, BACKUP_URI_KEY, SYNC_ADDRESS_KEY, ONBOARDING_DONE_KEY];
  const reads = await Promise.all(keys.map(readKey));
  const textOf = (key: string): string | null => reads.find((read) => read.key === key)?.text ?? null;

  const failures: StorageKeyFailure[] = [];
  const missingKeys: string[] = [];
  for (const read of reads) {
    if (read.failed) failures.push({ key: read.key, error: read.error ?? 'storage read failed' });
    else if (read.text === null) missingKeys.push(read.key);
  }

  // Detection is a local-only suggestion aid; opt-in (it slows
  // imports down by sampling every file), user-toggleable.
  const settings: AppSettings = {
    detectFromContent: textOf(DETECT_KEY) === '1',
    libraryUri: nonEmptyOrNull(textOf(LIBRARY_URI_KEY)),
    downloadsUri: nonEmptyOrNull(textOf(DOWNLOADS_URI_KEY)),
    backupUri: nonEmptyOrNull(textOf(BACKUP_URI_KEY)),
    syncAddress: nonEmptyOrNull(textOf(SYNC_ADDRESS_KEY)),
    onboardingDone: textOf(ONBOARDING_DONE_KEY) === '1',
  };

  return {
    settings,
    status: failures.length === 0 ? 'ok' : failures.length === reads.length ? 'read-failed' : 'partial',
    readFailed: failures.length > 0,
    failures,
    missingKeys,
  };
}

function nonEmptyOrNull(text: string | null): string | null {
  return text && text.length > 0 ? text : null;
}

export async function loadAppSettings(): Promise<AppSettings> {
  return (await loadAppSettingsDetailed()).settings;
}

/**
 * True when the library root URI itself could not be read. The
 * setting then holds its default (the internal root), which may
 * not be the configured root, so callers must not reconcile,
 * sweep, persist availability, or floor ids against it.
 */
export function libraryUriReadFailed(loaded: LoadedAppSettings): boolean {
  return loaded.failures.some((failure) => failure.key === LIBRARY_URI_KEY);
}

export function saveDetectFromContent(enabled: boolean): Promise<boolean> {
  return serializeStorageWrite(DETECT_KEY, async () => {
    try {
      await AsyncStorage.setItem(DETECT_KEY, enabled ? '1' : '0');
      return true;
    } catch {
      return false;
    }
  });
}

export function saveSyncAddress(address: string | null): Promise<boolean> {
  return serializeStorageWrite(SYNC_ADDRESS_KEY, async () => {
    try {
      if (address) await AsyncStorage.setItem(SYNC_ADDRESS_KEY, address);
      else await AsyncStorage.removeItem(SYNC_ADDRESS_KEY);
      return true;
    } catch {
      return false;
    }
  });
}

export function saveOnboardingDone(done: boolean): Promise<boolean> {
  return serializeStorageWrite(ONBOARDING_DONE_KEY, async () => {
    try {
      await AsyncStorage.setItem(ONBOARDING_DONE_KEY, done ? '1' : '0');
      return true;
    } catch {
      return false;
    }
  });
}

export function saveLibraryUri(uri: string | null): Promise<boolean> {
  return serializeStorageWrite(LIBRARY_URI_KEY, async () => {
    try {
      if (uri) await AsyncStorage.setItem(LIBRARY_URI_KEY, uri);
      else await AsyncStorage.removeItem(LIBRARY_URI_KEY);
      return true;
    } catch {
      return false;
    }
  });
}

/** Persisted Downloads folder (SAF tree URI), picked on first save. */
export function saveDownloadsUri(uri: string | null): Promise<boolean> {
  return serializeStorageWrite(DOWNLOADS_URI_KEY, async () => {
    try {
      if (uri) await AsyncStorage.setItem(DOWNLOADS_URI_KEY, uri);
      else await AsyncStorage.removeItem(DOWNLOADS_URI_KEY);
      return true;
    } catch {
      return false;
    }
  });
}

/** Persisted backup folder (SAF tree URI), picked on first export. */
export function saveBackupUri(uri: string | null): Promise<boolean> {
  return serializeStorageWrite(BACKUP_URI_KEY, async () => {
    try {
      if (uri) await AsyncStorage.setItem(BACKUP_URI_KEY, uri);
      else await AsyncStorage.removeItem(BACKUP_URI_KEY);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Parse stored hint votes. A value that is not a JSON object is
 * corrupt; malformed entries inside an object are skipped.
 */
function parseHintVotesDetailed(text: string | null): { votes: HintVotes; corrupt: boolean } {
  if (!text) return { votes: {}, corrupt: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { votes: {}, corrupt: true };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { votes: {}, corrupt: true };
  }
  const out: HintVotes = {};
  for (const [token, tally] of Object.entries(raw as Record<string, unknown>)) {
    if (token === '__proto__' || token === 'constructor' || token === 'prototype') continue;
    if (typeof tally !== 'object' || tally === null || Array.isArray(tally)) continue;
    const clean: Record<string, number> = {};
    for (const [subject, hits] of Object.entries(tally as Record<string, unknown>)) {
      if (subject === '__proto__' || subject === 'constructor' || subject === 'prototype') continue;
      if (typeof hits === 'number' && Number.isFinite(hits) && hits > 0) {
        Object.defineProperty(clean, subject, {
          value: Math.trunc(hits),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    if (Object.keys(clean).length > 0) {
      Object.defineProperty(out, token, {
        value: clean,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return { votes: out, corrupt: false };
}

export async function loadHintVotesDetailed(): Promise<LoadedHintVotes> {
  let text: string | null;
  try {
    text = await AsyncStorage.getItem(HINT_VOTES_KEY);
  } catch (error) {
    return { votes: {}, status: 'read-failed', corrupt: false, readFailed: true, error: errorMessage(error) };
  }
  if (text === null) {
    return { votes: {}, status: 'missing', corrupt: false, readFailed: false, error: null };
  }
  const parsed = parseHintVotesDetailed(text);
  return {
    votes: parsed.votes,
    status: parsed.corrupt ? 'corrupt' : 'ok',
    corrupt: parsed.corrupt,
    readFailed: false,
    error: null,
  };
}

export async function loadHintVotes(): Promise<HintVotes> {
  return (await loadHintVotesDetailed()).votes;
}

export function saveHintVotes(votes: HintVotes): Promise<boolean> {
  return serializeStorageWrite(HINT_VOTES_KEY, async () => {
    try {
      await AsyncStorage.setItem(HINT_VOTES_KEY, JSON.stringify(votes));
      return true;
    } catch {
      return false;
    }
  });
}
