/**
 * API-key storage (ذخیرهٔ امن کلیدها) — expo-secure-store (iOS
 * Keychain / Android Keystore), one value per provider, each far
 * under the platform size limit. Fallbacks are deliberate: when secure
 * storage is unavailable or fails, the key simply reads as absent
 * (the app stays usable; the settings screen says so) instead of
 * silently downgrading to plaintext storage.
 */
import * as SecureStore from 'expo-secure-store';
import type { AiProviderId } from './types';

const KEYS: Record<AiProviderId, string> = {
  openrouter: 'darspack.ai.openrouterKey',
  google: 'darspack.ai.googleKey',
};

const INVALID_API_KEY_CHARS_RE = /[\s\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const MAX_API_KEY_CHARS = 4096;

/**
 * Header-safe key form (trimmed, no internal whitespace/control/bidi
 * characters), or null when the value cannot be a provider key.
 * Showing a malformed stored value as absent is safer than sending
 * it in an Authorization header.
 */
function cleanStoredKey(key: string | null): string | null {
  if (typeof key !== 'string') return null;
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > MAX_API_KEY_CHARS) return null;
  return INVALID_API_KEY_CHARS_RE.test(trimmed) ? null : trimmed;
}

export interface ApiKeyLoadResult {
  key: string | null;
  /** True when the read threw rather than returning an absent value. */
  readFailed: boolean;
  /** False when secure storage is unavailable on this device. */
  available: boolean;
}

/**
 * Read a key while distinguishing a failed secure-store read from a
 * genuinely absent key, so callers do not report a key as deleted
 * after a transient keystore error.
 */
export async function loadApiKeyDetailed(provider: AiProviderId): Promise<ApiKeyLoadResult> {
  try {
    const available = await SecureStore.isAvailableAsync();
    if (!available) return { key: null, readFailed: false, available: false };
    const value = await SecureStore.getItemAsync(KEYS[provider]);
    return { key: cleanStoredKey(value), readFailed: false, available: true };
  } catch {
    return { key: null, readFailed: true, available: true };
  }
}

export async function loadApiKey(provider: AiProviderId): Promise<string | null> {
  return (await loadApiKeyDetailed(provider)).key;
}

/**
 * Save (or, for an empty key, delete) one provider key.
 * Returns true only when reading the value back matches the intended
 * value (null for a delete); false when secure storage is unavailable
 * or any step fails.
 */
export async function saveApiKey(provider: AiProviderId, key: string | null): Promise<boolean> {
  // A malformed non-empty key is refused outright: treating it as a
  // delete would silently drop the stored key on a paste mistake.
  if (typeof key === 'string' && key.trim() && !cleanStoredKey(key)) return false;
  try {
    if (!(await SecureStore.isAvailableAsync())) return false;
    const intended = cleanStoredKey(key);
    if (intended) {
      await SecureStore.setItemAsync(KEYS[provider], intended);
    } else {
      await SecureStore.deleteItemAsync(KEYS[provider]);
    }
    return (await loadApiKey(provider)) === intended;
  } catch {
    return false;
  }
}

export async function secureStoreAvailable(): Promise<boolean> {
  try {
    return await SecureStore.isAvailableAsync();
  } catch {
    return false;
  }
}
