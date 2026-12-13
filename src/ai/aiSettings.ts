/**
 * Non-secret AI preferences (تنظیمات دستیار): active provider, the
 * chosen model id per provider, and the default access tier. API keys
 * are stored separately in the secure store (see keyStore.ts) and
 * never land in AsyncStorage.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_AI_SETTINGS, type AiAccessTier, type AiProviderId, type AiSettings } from './types';

const PROVIDER_KEY = 'darspack.aiProvider';
const OPENROUTER_MODEL_KEY = 'darspack.aiOpenRouterModel';
const GOOGLE_MODEL_KEY = 'darspack.aiGoogleModel';
const DEFAULT_TIER_KEY = 'darspack.aiDefaultTier';
const TITLE_PROVIDER_KEY = 'darspack.aiTitleProvider';
const TITLE_MODEL_KEY = 'darspack.aiTitleModel';

export async function loadAiSettings(): Promise<AiSettings> {
  try {
    const [provider, openrouterModel, googleModel, tier, titleProvider, titleModel] = await Promise.all([
      AsyncStorage.getItem(PROVIDER_KEY),
      AsyncStorage.getItem(OPENROUTER_MODEL_KEY),
      AsyncStorage.getItem(GOOGLE_MODEL_KEY),
      AsyncStorage.getItem(DEFAULT_TIER_KEY),
      AsyncStorage.getItem(TITLE_PROVIDER_KEY),
      AsyncStorage.getItem(TITLE_MODEL_KEY),
    ]);
    return {
      provider: provider === 'google' ? 'google' : 'openrouter',
      openrouterModel: openrouterModel && openrouterModel.trim() ? openrouterModel.trim() : null,
      googleModel: googleModel && googleModel.trim() ? googleModel.trim() : null,
      defaultTier: tier === 'auto' || tier === 'full' ? tier : 'strict',
      titleProvider: titleProvider === 'google' ? 'google' : 'openrouter',
      titleModel: titleModel && titleModel.trim() ? titleModel.trim() : null,
    };
  } catch {
    return { ...DEFAULT_AI_SETTINGS };
  }
}

async function setOrRemove(key: string, value: string | null): Promise<void> {
  try {
    if (value) await AsyncStorage.setItem(key, value);
    else await AsyncStorage.removeItem(key);
  } catch {
    // Best-effort.
  }
}

export function saveAiProvider(provider: AiProviderId): Promise<void> {
  return setOrRemove(PROVIDER_KEY, provider);
}

export function saveAiModel(provider: AiProviderId, model: string | null): Promise<void> {
  return setOrRemove(provider === 'openrouter' ? OPENROUTER_MODEL_KEY : GOOGLE_MODEL_KEY, model);
}

export function saveAiDefaultTier(tier: AiAccessTier): Promise<void> {
  return setOrRemove(DEFAULT_TIER_KEY, tier);
}

export function saveAiTitleProvider(provider: AiProviderId): Promise<void> {
  return setOrRemove(TITLE_PROVIDER_KEY, provider);
}

export function saveAiTitleModel(model: string | null): Promise<void> {
  return setOrRemove(TITLE_MODEL_KEY, model);
}
