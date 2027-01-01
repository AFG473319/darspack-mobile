import { beforeEach, describe, expect, it, vi } from 'vitest';

const secureStore = vi.hoisted(() => ({
  isAvailableAsync: vi.fn(async () => true),
  getItemAsync: vi.fn(async (): Promise<string | null> => null),
  setItemAsync: vi.fn(async (_key: string, _value: string) => undefined),
  deleteItemAsync: vi.fn(async (_key: string) => undefined),
}));

vi.mock('expo-secure-store', () => secureStore);

import { loadApiKey, loadApiKeyDetailed, saveApiKey } from './keyStore';

beforeEach(() => {
  secureStore.isAvailableAsync.mockReset().mockResolvedValue(true);
  secureStore.getItemAsync.mockReset().mockResolvedValue(null);
  secureStore.setItemAsync.mockReset().mockResolvedValue(undefined);
  secureStore.deleteItemAsync.mockReset().mockResolvedValue(undefined);
});

describe('saveApiKey', () => {
  it('returns true when the stored value reads back as intended', async () => {
    secureStore.getItemAsync.mockResolvedValue('key-1');
    await expect(saveApiKey('openrouter', '  key-1  ')).resolves.toBe(true);
    expect(secureStore.setItemAsync).toHaveBeenCalledWith('darspack.ai.openrouterKey', 'key-1');
  });

  it('returns true for a delete when nothing reads back', async () => {
    secureStore.getItemAsync.mockResolvedValue(null);
    await expect(saveApiKey('google', null)).resolves.toBe(true);
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith('darspack.ai.googleKey');
  });

  it('returns false when writing throws', async () => {
    secureStore.setItemAsync.mockRejectedValueOnce(new Error('write failed'));
    await expect(saveApiKey('openrouter', 'key-1')).resolves.toBe(false);
  });

  it('returns false when reading back does not match the intended value', async () => {
    secureStore.getItemAsync.mockResolvedValue('other-key');
    await expect(saveApiKey('openrouter', 'key-1')).resolves.toBe(false);
  });

  it('returns false when deleting throws', async () => {
    secureStore.deleteItemAsync.mockRejectedValueOnce(new Error('delete failed'));
    await expect(saveApiKey('openrouter', '')).resolves.toBe(false);
  });

  it('returns false when a delete does not clear the stored value', async () => {
    secureStore.getItemAsync.mockResolvedValue('still-there');
    await expect(saveApiKey('openrouter', null)).resolves.toBe(false);
  });

  it('returns false when secure storage is unavailable', async () => {
    secureStore.isAvailableAsync.mockResolvedValue(false);
    await expect(saveApiKey('openrouter', 'key-1')).resolves.toBe(false);
    expect(secureStore.setItemAsync).not.toHaveBeenCalled();
  });

  it('refuses a malformed key without deleting the stored one', async () => {
    await expect(saveApiKey('openrouter', 'ke y')).resolves.toBe(false);
    await expect(saveApiKey('openrouter', 'k'.repeat(5000))).resolves.toBe(false);
    expect(secureStore.setItemAsync).not.toHaveBeenCalled();
    expect(secureStore.deleteItemAsync).not.toHaveBeenCalled();
  });
});

describe('loadApiKey', () => {
  it('returns a trimmed stored key', async () => {
    secureStore.getItemAsync.mockResolvedValue('  key-1  ');
    await expect(loadApiKey('google')).resolves.toBe('key-1');
  });

  it('treats a malformed stored value as absent', async () => {
    secureStore.getItemAsync.mockResolvedValue('ke y');
    await expect(loadApiKey('google')).resolves.toBeNull();
    secureStore.getItemAsync.mockResolvedValue('key\u202E');
    await expect(loadApiKey('google')).resolves.toBeNull();
  });
});

describe('loadApiKeyDetailed', () => {
  it('distinguishes a read failure from an absent key', async () => {
    secureStore.getItemAsync.mockRejectedValueOnce(new Error('keystore locked'));
    const failed = await loadApiKeyDetailed('openrouter');
    expect(failed.readFailed).toBe(true);
    expect(failed.key).toBeNull();

    const absent = await loadApiKeyDetailed('openrouter');
    expect(absent).toEqual({ key: null, readFailed: false, available: true });
  });

  it('reports when secure storage is unavailable', async () => {
    secureStore.isAvailableAsync.mockResolvedValueOnce(false);
    await expect(loadApiKeyDetailed('google')).resolves.toEqual({
      key: null,
      readFailed: false,
      available: false,
    });
  });
});
