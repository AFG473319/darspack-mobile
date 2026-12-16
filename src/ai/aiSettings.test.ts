import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMocks = vi.hoisted(() => ({
  getItem: vi.fn(async (_key: string): Promise<string | null> => null),
  setItem: vi.fn(async (_key: string, _value: string): Promise<void> => undefined),
  removeItem: vi.fn(async (_key: string): Promise<void> => undefined),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storageMocks }));

import {
  AI_DEFAULT_TIER_KEY,
  AI_GOOGLE_MODEL_KEY,
  AI_OPENROUTER_MODEL_KEY,
  AI_PROVIDER_KEY,
  AI_TITLE_MODEL_KEY,
  AI_TITLE_PROVIDER_KEY,
  loadAiSettings,
  loadAiSettingsDetailed,
  saveAiDefaultTier,
  saveAiModel,
  saveAiProvider,
  saveAiTitleModel,
  saveAiTitleProvider,
} from './aiSettings';
import { DEFAULT_AI_SETTINGS } from './types';

const store = new Map<string, string>();

const allAiSettingsKeys = [
  AI_PROVIDER_KEY,
  AI_OPENROUTER_MODEL_KEY,
  AI_GOOGLE_MODEL_KEY,
  AI_DEFAULT_TIER_KEY,
  AI_TITLE_PROVIDER_KEY,
  AI_TITLE_MODEL_KEY,
];

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  storageMocks.getItem.mockImplementation(async (key) => store.get(key) ?? null);
  storageMocks.setItem.mockImplementation(async (key, value) => {
    store.set(key, value);
  });
  storageMocks.removeItem.mockImplementation(async (key) => {
    store.delete(key);
  });
});

describe('loadAiSettingsDetailed', () => {
  it('reports all-missing keys as defaults with no failures', async () => {
    const loaded = await loadAiSettingsDetailed();
    expect(loaded.settings).toEqual(DEFAULT_AI_SETTINGS);
    expect(loaded.status).toBe('ok');
    expect(loaded.readFailed).toBe(false);
    expect(loaded.failures).toEqual([]);
    expect(loaded.missingKeys).toEqual(expect.arrayContaining(allAiSettingsKeys));
    expect(loaded.missingKeys).toHaveLength(allAiSettingsKeys.length);
  });

  it('loads every stored preference, trimming model ids', async () => {
    store.set(AI_PROVIDER_KEY, 'google');
    store.set(AI_OPENROUTER_MODEL_KEY, '  openai/example  ');
    store.set(AI_GOOGLE_MODEL_KEY, 'gemini-example');
    store.set(AI_DEFAULT_TIER_KEY, 'full');
    store.set(AI_TITLE_PROVIDER_KEY, 'google');
    store.set(AI_TITLE_MODEL_KEY, 'gemini-title');
    const loaded = await loadAiSettingsDetailed();
    expect(loaded.settings).toEqual({
      provider: 'google',
      openrouterModel: 'openai/example',
      googleModel: 'gemini-example',
      defaultTier: 'full',
      titleProvider: 'google',
      titleModel: 'gemini-title',
    });
    expect(loaded.status).toBe('ok');
    expect(loaded.failures).toEqual([]);
    expect(loaded.missingKeys).toEqual([]);
    expect(await loadAiSettings()).toEqual(loaded.settings);
  });

  it('falls back per field for unrecognized stored values', async () => {
    store.set(AI_PROVIDER_KEY, 'bogus');
    store.set(AI_OPENROUTER_MODEL_KEY, '   ');
    store.set(AI_DEFAULT_TIER_KEY, 'bogus');
    store.set(AI_TITLE_PROVIDER_KEY, 'bogus');
    const loaded = await loadAiSettingsDetailed();
    expect(loaded.settings).toEqual(DEFAULT_AI_SETTINGS);
    expect(loaded.status).toBe('ok');
    expect(loaded.failures).toEqual([]);
    expect(loaded.missingKeys).toEqual([
      AI_GOOGLE_MODEL_KEY,
      AI_TITLE_MODEL_KEY,
    ]);
  });

  it('keeps the other preferences when one key fails to read', async () => {
    store.set(AI_PROVIDER_KEY, 'google');
    store.set(AI_GOOGLE_MODEL_KEY, 'gemini-example');
    store.set(AI_DEFAULT_TIER_KEY, 'auto');
    storageMocks.getItem.mockImplementation(async (key) => {
      if (key === AI_PROVIDER_KEY) throw new Error('provider unreadable');
      return store.get(key) ?? null;
    });
    const loaded = await loadAiSettingsDetailed();
    expect(loaded.status).toBe('partial');
    expect(loaded.readFailed).toBe(true);
    expect(loaded.failures).toEqual([{ key: AI_PROVIDER_KEY, error: 'provider unreadable' }]);
    expect(loaded.missingKeys).not.toContain(AI_PROVIDER_KEY);
    // Only the failed field falls back; the rest survive.
    expect(loaded.settings.provider).toBe('openrouter');
    expect(loaded.settings.googleModel).toBe('gemini-example');
    expect(loaded.settings.defaultTier).toBe('auto');
    // The plain loader returns the same partial settings.
    expect(await loadAiSettings()).toEqual(loaded.settings);
  });

  it('reports read-failed when every key fails to read', async () => {
    storageMocks.getItem.mockRejectedValue(new Error('storage unavailable'));
    const loaded = await loadAiSettingsDetailed();
    expect(loaded.status).toBe('read-failed');
    expect(loaded.readFailed).toBe(true);
    expect(loaded.failures).toHaveLength(allAiSettingsKeys.length);
    expect(loaded.failures[0]).toEqual({ key: AI_PROVIDER_KEY, error: 'storage unavailable' });
    expect(loaded.missingKeys).toEqual([]);
    expect(loaded.settings).toEqual(DEFAULT_AI_SETTINGS);
  });
});

describe('ai setting saves', () => {
  it('saveAiProvider stores the provider and reports success', async () => {
    await expect(saveAiProvider('google')).resolves.toBe(true);
    expect(store.get(AI_PROVIDER_KEY)).toBe('google');
  });

  it('saveAiProvider reports a failed write as false', async () => {
    storageMocks.setItem.mockRejectedValue(new Error('disk full'));
    await expect(saveAiProvider('google')).resolves.toBe(false);
    expect(store.has(AI_PROVIDER_KEY)).toBe(false);
  });

  it('saveAiModel writes to the key of the given provider', async () => {
    await expect(saveAiModel('openrouter', 'openai/example')).resolves.toBe(true);
    await expect(saveAiModel('google', 'gemini-example')).resolves.toBe(true);
    expect(store.get(AI_OPENROUTER_MODEL_KEY)).toBe('openai/example');
    expect(store.get(AI_GOOGLE_MODEL_KEY)).toBe('gemini-example');
  });

  it('saveAiModel cleans and caps model ids', async () => {
    await expect(saveAiModel('openrouter', `\u202E${'m'.repeat(400)}`)).resolves.toBe(true);
    const stored = store.get(AI_OPENROUTER_MODEL_KEY) ?? '';
    expect(Array.from(stored).length).toBeLessThanOrEqual(300);
    expect(stored).not.toContain('\u202E');
    await expect(saveAiTitleModel('  title/model  ')).resolves.toBe(true);
    expect(store.get(AI_TITLE_MODEL_KEY)).toBe('title/model');
  });

  it('loads stored model ids cleaned of control and bidi characters', async () => {
    store.set(AI_OPENROUTER_MODEL_KEY, 'openai/ex\u202Eample');
    const loaded = await loadAiSettings();
    expect(loaded.openrouterModel).toBe('openai/example');
  });

  it('saveAiModel removes the key for a null model and reports failure', async () => {
    store.set(AI_GOOGLE_MODEL_KEY, 'gemini-example');
    await expect(saveAiModel('google', null)).resolves.toBe(true);
    expect(store.has(AI_GOOGLE_MODEL_KEY)).toBe(false);

    storageMocks.removeItem.mockRejectedValue(new Error('disk full'));
    await expect(saveAiModel('google', null)).resolves.toBe(false);
  });

  it('saveAiDefaultTier stores the tier and reports failure', async () => {
    await expect(saveAiDefaultTier('auto')).resolves.toBe(true);
    expect(store.get(AI_DEFAULT_TIER_KEY)).toBe('auto');

    storageMocks.setItem.mockRejectedValue(new Error('disk full'));
    await expect(saveAiDefaultTier('full')).resolves.toBe(false);
    expect(store.get(AI_DEFAULT_TIER_KEY)).toBe('auto');
  });

  it('title provider and model saves report success and failure', async () => {
    await expect(saveAiTitleProvider('google')).resolves.toBe(true);
    await expect(saveAiTitleModel('gemini-title')).resolves.toBe(true);
    expect(store.get(AI_TITLE_PROVIDER_KEY)).toBe('google');
    expect(store.get(AI_TITLE_MODEL_KEY)).toBe('gemini-title');

    storageMocks.setItem.mockRejectedValue(new Error('disk full'));
    storageMocks.removeItem.mockRejectedValue(new Error('disk full'));
    await expect(saveAiTitleProvider('openrouter')).resolves.toBe(false);
    await expect(saveAiTitleModel(null)).resolves.toBe(false);
  });
});
