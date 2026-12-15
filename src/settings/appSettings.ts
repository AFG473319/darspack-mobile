// App settings persistence (AsyncStorage): content-detection toggle,
// library root folder, and learned classification hints. Storage
// failures must never crash startup — reads fall back to defaults
// and saves report failure by returning false instead of throwing.
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { HintVotes } from '../core/suggest';

const DETECT_KEY = 'darspack.detectFromContent';
const LIBRARY_URI_KEY = 'darspack.libraryUri';
const DOWNLOADS_URI_KEY = 'darspack.downloadsUri';
const BACKUP_URI_KEY = 'darspack.backupUri';
const HINT_VOTES_KEY = 'darspack.hintVotes';
const SYNC_ADDRESS_KEY = 'darspack.syncAddress';
const ONBOARDING_DONE_KEY = 'darspack.onboardingDone';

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

export async function loadAppSettings(): Promise<AppSettings> {
  try {
    const [detect, libraryUri, downloadsUri, backupUri, syncAddress, onboardingDone] = await Promise.all([
      AsyncStorage.getItem(DETECT_KEY),
      AsyncStorage.getItem(LIBRARY_URI_KEY),
      AsyncStorage.getItem(DOWNLOADS_URI_KEY),
      AsyncStorage.getItem(BACKUP_URI_KEY),
      AsyncStorage.getItem(SYNC_ADDRESS_KEY),
      AsyncStorage.getItem(ONBOARDING_DONE_KEY),
    ]);
    // Detection is a local-only suggestion aid; opt-in (it slows
    // imports down by sampling every file), user-toggleable.
    return {
      detectFromContent: detect === '1',
      libraryUri: libraryUri && libraryUri.length > 0 ? libraryUri : null,
      downloadsUri: downloadsUri && downloadsUri.length > 0 ? downloadsUri : null,
      backupUri: backupUri && backupUri.length > 0 ? backupUri : null,
      syncAddress: syncAddress && syncAddress.length > 0 ? syncAddress : null,
      onboardingDone: onboardingDone === '1',
    };
  } catch {
    return {
      detectFromContent: false,
      libraryUri: null,
      downloadsUri: null,
      backupUri: null,
      syncAddress: null,
      onboardingDone: false,
    };
  }
}

export async function saveDetectFromContent(enabled: boolean): Promise<boolean> {
  try {
    await AsyncStorage.setItem(DETECT_KEY, enabled ? '1' : '0');
    return true;
  } catch {
    return false;
  }
}

export async function saveSyncAddress(address: string | null): Promise<boolean> {
  try {
    if (address) await AsyncStorage.setItem(SYNC_ADDRESS_KEY, address);
    else await AsyncStorage.removeItem(SYNC_ADDRESS_KEY);
    return true;
  } catch {
    return false;
  }
}

export async function saveOnboardingDone(done: boolean): Promise<boolean> {
  try {
    await AsyncStorage.setItem(ONBOARDING_DONE_KEY, done ? '1' : '0');
    return true;
  } catch {
    return false;
  }
}

export async function saveLibraryUri(uri: string | null): Promise<boolean> {
  try {
    if (uri) await AsyncStorage.setItem(LIBRARY_URI_KEY, uri);
    else await AsyncStorage.removeItem(LIBRARY_URI_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Persisted Downloads folder (SAF tree URI), picked on first save. */
export async function saveDownloadsUri(uri: string | null): Promise<boolean> {
  try {
    if (uri) await AsyncStorage.setItem(DOWNLOADS_URI_KEY, uri);
    else await AsyncStorage.removeItem(DOWNLOADS_URI_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Persisted backup folder (SAF tree URI), picked on first export. */
export async function saveBackupUri(uri: string | null): Promise<boolean> {
  try {
    if (uri) await AsyncStorage.setItem(BACKUP_URI_KEY, uri);
    else await AsyncStorage.removeItem(BACKUP_URI_KEY);
    return true;
  } catch {
    return false;
  }
}

function parseHintVotes(text: string | null): HintVotes {
  if (!text) return {};
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
    const out: HintVotes = {};
    for (const [token, tally] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof tally !== 'object' || tally === null || Array.isArray(tally)) continue;
      const clean: Record<string, number> = {};
      for (const [subject, hits] of Object.entries(tally as Record<string, unknown>)) {
        if (typeof hits === 'number' && Number.isFinite(hits) && hits > 0) {
          clean[subject] = Math.trunc(hits);
        }
      }
      if (Object.keys(clean).length > 0) out[token] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

export async function loadHintVotes(): Promise<HintVotes> {
  try {
    return parseHintVotes(await AsyncStorage.getItem(HINT_VOTES_KEY));
  } catch {
    return {};
  }
}

export async function saveHintVotes(votes: HintVotes): Promise<boolean> {
  try {
    await AsyncStorage.setItem(HINT_VOTES_KEY, JSON.stringify(votes));
    return true;
  } catch {
    return false;
  }
}
