// LAN connection settings (desktop host + PIN) persistence.
// baseUrl is the full "host:port" the desktop share screen shows — the
// desktop binds an ephemeral port, so there is no default to fill in.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { latinDigits } from '../core/normalize';
import { normalizeBaseUrl, type LanConfig } from '../api/client';

const BASE_URL_KEY = 'darspack.baseUrl';
const PIN_KEY = 'darspack.pin';

// The desktop PIN is 6 Latin digits compared as ASCII bytes; Persian or
// Arabic digits typed on a Persian keyboard must collapse before ?pin=.
function cleanPin(pin: string): string {
  return latinDigits(pin).replace(/\D/g, '');
}

export async function loadLanConfig(): Promise<LanConfig> {
  try {
    const [baseUrl, pin] = await Promise.all([
      AsyncStorage.getItem(BASE_URL_KEY),
      AsyncStorage.getItem(PIN_KEY),
    ]);
    // Re-clean on load so values stored by an older/plain build (raw
    // paste with trailing slash or Persian digits) still work.
    return { baseUrl: normalizeBaseUrl(baseUrl ?? ''), pin: cleanPin(pin ?? '') };
  } catch {
    // Storage unavailable must read as "not connected yet", never crash
    // app startup — same rule as the desktop web client's storageGet.
    return { baseUrl: '', pin: '' };
  }
}

export async function saveLanConfig(cfg: LanConfig): Promise<void> {
  // One multiSet so host and PIN are never saved from different edits.
  await AsyncStorage.multiSet([
    [BASE_URL_KEY, normalizeBaseUrl(cfg.baseUrl)],
    [PIN_KEY, cleanPin(cfg.pin)],
  ]);
}

export async function clearLanConfig(): Promise<void> {
  await AsyncStorage.multiRemove([BASE_URL_KEY, PIN_KEY]);
}
