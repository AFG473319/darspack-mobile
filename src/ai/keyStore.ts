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

export async function loadApiKey(provider: AiProviderId): Promise<string | null> {
  try {
    if (!(await SecureStore.isAvailableAsync())) return null;
    const value = await SecureStore.getItemAsync(KEYS[provider]);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Save (or, for an empty key, delete) one provider key.
 * Returns true only when reading the value back matches the intended
 * value (null for a delete); false when secure storage is unavailable
 * or any step fails.
 */
export async function saveApiKey(provider: AiProviderId, key: string | null): Promise<boolean> {
  try {
    if (!(await SecureStore.isAvailableAsync())) return false;
    const intended = key && key.trim() ? key.trim() : null;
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
