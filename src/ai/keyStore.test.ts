import { beforeEach, describe, expect, it, vi } from 'vitest';

const secureStore = vi.hoisted(() => ({
  isAvailableAsync: vi.fn(async () => true),
  getItemAsync: vi.fn(async (): Promise<string | null> => null),
  setItemAsync: vi.fn(async (_key: string, _value: string) => undefined),
  deleteItemAsync: vi.fn(async (_key: string) => undefined),
}));

vi.mock('expo-secure-store', () => secureStore);

import { saveApiKey } from './keyStore';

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
});
