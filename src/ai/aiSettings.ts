/**
 * Non-secret AI preferences (تنظیمات دستیار): active provider, the
 * chosen model id per provider, and the default access tier. API keys
 * are stored separately in the secure store (see keyStore.ts) and
 * never land in AsyncStorage.
 *
 * Each key is read independently: a failed read falls back to that
 * key's default only, while the detailed loader reports which keys
 * failed and which were missing (a legit default), so one bad key
 * cannot silently reset every other preference. Saves resolve to
 * whether the value was actually stored.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { serializeStorageWrite } from '../core/storageQueue';
import { cleanSingleLineField, type AiAccessTier, type AiProviderId, type AiSettings } from './types';

export const AI_PROVIDER_KEY = 'darspack.aiProvider';
export const AI_OPENROUTER_MODEL_KEY = 'darspack.aiOpenRouterModel';
export const AI_GOOGLE_MODEL_KEY = 'darspack.aiGoogleModel';
export const AI_DEFAULT_TIER_KEY = 'darspack.aiDefaultTier';
export const AI_TITLE_PROVIDER_KEY = 'darspack.aiTitleProvider';
export const AI_TITLE_MODEL_KEY = 'darspack.aiTitleModel';

/** One key whose read failed; the matching field holds its default. */
export interface AiSettingsKeyFailure {
  key: string;
  error: string;
}

/** 'ok' no failures, 'partial' some keys failed, 'read-failed' all of them did. */
export type AiSettingsLoadStatus = 'ok' | 'partial' | 'read-failed';

export interface LoadedAiSettings {
  settings: AiSettings;
  status: AiSettingsLoadStatus;
  readFailed: boolean;
  /** Keys that could not be read, each with the failure message. */
  failures: AiSettingsKeyFailure[];
  /** Keys read successfully with no stored value (defaults apply). */
  missingKeys: string[];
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

export async function loadAiSettingsDetailed(): Promise<LoadedAiSettings> {
  const keys = [
    AI_PROVIDER_KEY,
    AI_OPENROUTER_MODEL_KEY,
    AI_GOOGLE_MODEL_KEY,
    AI_DEFAULT_TIER_KEY,
    AI_TITLE_PROVIDER_KEY,
    AI_TITLE_MODEL_KEY,
  ];
  const reads = await Promise.all(keys.map(readKey));
  const textOf = (key: string): string | null => reads.find((read) => read.key === key)?.text ?? null;

  const failures: AiSettingsKeyFailure[] = [];
  const missingKeys: string[] = [];
  for (const read of reads) {
    if (read.failed) failures.push({ key: read.key, error: read.error ?? 'storage read failed' });
    else if (read.text === null) missingKeys.push(read.key);
  }

  const provider = textOf(AI_PROVIDER_KEY);
  const tier = textOf(AI_DEFAULT_TIER_KEY);
  const titleProvider = textOf(AI_TITLE_PROVIDER_KEY);
  const settings: AiSettings = {
    provider: provider === 'google' ? 'google' : 'openrouter',
    openrouterModel: trimmedOrNull(textOf(AI_OPENROUTER_MODEL_KEY)),
    googleModel: trimmedOrNull(textOf(AI_GOOGLE_MODEL_KEY)),
    defaultTier: tier === 'auto' || tier === 'full' ? tier : 'strict',
    titleProvider: titleProvider === 'google' ? 'google' : 'openrouter',
    titleModel: trimmedOrNull(textOf(AI_TITLE_MODEL_KEY)),
  };

  return {
    settings,
    status: failures.length === 0 ? 'ok' : failures.length === reads.length ? 'read-failed' : 'partial',
    readFailed: failures.length > 0,
    failures,
    missingKeys,
  };
}

/** Model ids are single tokens: no bidi/control characters, capped. */
export const MAX_AI_MODEL_ID_CHARS = 300;

function trimmedOrNull(text: string | null): string | null {
  if (!text) return null;
  const cleaned = cleanSingleLineField(text, MAX_AI_MODEL_ID_CHARS);
  return cleaned ? cleaned : null;
}

function cleanModelId(model: string | null): string | null {
  return trimmedOrNull(model);
}

export async function loadAiSettings(): Promise<AiSettings> {
  return (await loadAiSettingsDetailed()).settings;
}

function setOrRemove(key: string, value: string | null): Promise<boolean> {
  return serializeStorageWrite(key, async () => {
    try {
      if (value) await AsyncStorage.setItem(key, value);
      else await AsyncStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  });
}

export function saveAiProvider(provider: AiProviderId): Promise<boolean> {
  return setOrRemove(AI_PROVIDER_KEY, provider);
}

export function saveAiModel(provider: AiProviderId, model: string | null): Promise<boolean> {
  return setOrRemove(
    provider === 'openrouter' ? AI_OPENROUTER_MODEL_KEY : AI_GOOGLE_MODEL_KEY,
    cleanModelId(model),
  );
}

export function saveAiDefaultTier(tier: AiAccessTier): Promise<boolean> {
  return setOrRemove(AI_DEFAULT_TIER_KEY, tier);
}

export function saveAiTitleProvider(provider: AiProviderId): Promise<boolean> {
  return setOrRemove(AI_TITLE_PROVIDER_KEY, provider);
}

export function saveAiTitleModel(model: string | null): Promise<boolean> {
  return setOrRemove(AI_TITLE_MODEL_KEY, cleanModelId(model));
}
