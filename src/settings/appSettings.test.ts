import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMocks = vi.hoisted(() => ({
  getItem: vi.fn(async (_key: string): Promise<string | null> => null),
  setItem: vi.fn(async (_key: string, _value: string): Promise<void> => undefined),
  removeItem: vi.fn(async (_key: string): Promise<void> => undefined),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storageMocks }));

import {
  BACKUP_URI_KEY,
  DETECT_KEY,
  DOWNLOADS_URI_KEY,
  HINT_VOTES_KEY,
  LIBRARY_URI_KEY,
  ONBOARDING_DONE_KEY,
  SYNC_ADDRESS_KEY,
  loadAppSettings,
  loadAppSettingsDetailed,
  loadHintVotes,
  loadHintVotesDetailed,
  saveDetectFromContent,
  saveHintVotes,
  saveLibraryUri,
} from './appSettings';

const store = new Map<string, string>();

const allSettingsKeys = [
  DETECT_KEY,
  LIBRARY_URI_KEY,
  DOWNLOADS_URI_KEY,
  BACKUP_URI_KEY,
  SYNC_ADDRESS_KEY,
  ONBOARDING_DONE_KEY,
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

describe('loadAppSettingsDetailed', () => {
  it('reports all-missing keys as defaults with no failures', async () => {
    const loaded = await loadAppSettingsDetailed();
    expect(loaded.settings).toEqual({
      detectFromContent: false,
      libraryUri: null,
      downloadsUri: null,
      backupUri: null,
      syncAddress: null,
      onboardingDone: false,
    });
    expect(loaded.status).toBe('ok');
    expect(loaded.readFailed).toBe(false);
    expect(loaded.failures).toEqual([]);
    expect(loaded.missingKeys).toEqual(expect.arrayContaining(allSettingsKeys));
    expect(loaded.missingKeys).toHaveLength(allSettingsKeys.length);
  });

  it('loads every stored setting', async () => {
    store.set(DETECT_KEY, '1');
    store.set(LIBRARY_URI_KEY, 'content://library');
    store.set(DOWNLOADS_URI_KEY, 'content://downloads');
    store.set(BACKUP_URI_KEY, 'content://backup');
    store.set(SYNC_ADDRESS_KEY, '192.168.1.10:1234');
    store.set(ONBOARDING_DONE_KEY, '1');
    const loaded = await loadAppSettingsDetailed();
    expect(loaded.settings).toEqual({
      detectFromContent: true,
      libraryUri: 'content://library',
      downloadsUri: 'content://downloads',
      backupUri: 'content://backup',
      syncAddress: '192.168.1.10:1234',
      onboardingDone: true,
    });
    expect(loaded.status).toBe('ok');
    expect(loaded.failures).toEqual([]);
    expect(loaded.missingKeys).toEqual([]);
    expect(await loadAppSettings()).toEqual(loaded.settings);
  });

  it('keeps the other settings when one key fails to read', async () => {
    store.set(DETECT_KEY, '1');
    store.set(LIBRARY_URI_KEY, 'content://library');
    store.set(SYNC_ADDRESS_KEY, '192.168.1.10:1234');
    store.set(ONBOARDING_DONE_KEY, '1');
    storageMocks.getItem.mockImplementation(async (key) => {
      if (key === LIBRARY_URI_KEY) throw new Error('library uri unreadable');
      return store.get(key) ?? null;
    });
    const loaded = await loadAppSettingsDetailed();
    expect(loaded.status).toBe('partial');
    expect(loaded.readFailed).toBe(true);
    expect(loaded.failures).toEqual([{ key: LIBRARY_URI_KEY, error: 'library uri unreadable' }]);
    expect(loaded.missingKeys).not.toContain(LIBRARY_URI_KEY);
    // Only the failed field falls back; the rest survive.
    expect(loaded.settings.libraryUri).toBeNull();
    expect(loaded.settings.detectFromContent).toBe(true);
    expect(loaded.settings.syncAddress).toBe('192.168.1.10:1234');
    expect(loaded.settings.onboardingDone).toBe(true);
  });

  it('reports read-failed when every key fails to read', async () => {
    storageMocks.getItem.mockRejectedValue(new Error('storage unavailable'));
    const loaded = await loadAppSettingsDetailed();
    expect(loaded.status).toBe('read-failed');
    expect(loaded.readFailed).toBe(true);
    expect(loaded.failures).toHaveLength(allSettingsKeys.length);
    expect(loaded.failures[0]).toEqual({ key: DETECT_KEY, error: 'storage unavailable' });
    expect(loaded.missingKeys).toEqual([]);
    expect(loaded.settings).toEqual({
      detectFromContent: false,
      libraryUri: null,
      downloadsUri: null,
      backupUri: null,
      syncAddress: null,
      onboardingDone: false,
    });
  });
});

describe('loadHintVotesDetailed', () => {
  it('reports a missing key as an empty vote set', async () => {
    await expect(loadHintVotesDetailed()).resolves.toEqual({
      votes: {},
      status: 'missing',
      corrupt: false,
      readFailed: false,
      error: null,
    });
  });

  it('loads stored votes and round-trips through saveHintVotes', async () => {
    await expect(saveHintVotes({ مثلث: { ریاضی: 2 } })).resolves.toBe(true);
    const loaded = await loadHintVotesDetailed();
    expect(loaded).toEqual({
      votes: { مثلث: { ریاضی: 2 } },
      status: 'ok',
      corrupt: false,
      readFailed: false,
      error: null,
    });
    expect(await loadHintVotes()).toEqual({ مثلث: { ریاضی: 2 } });
  });

  it('reports corrupt JSON instead of a silent empty vote set', async () => {
    store.set(HINT_VOTES_KEY, 'not json {{');
    const loaded = await loadHintVotesDetailed();
    expect(loaded).toEqual({
      votes: {},
      status: 'corrupt',
      corrupt: true,
      readFailed: false,
      error: null,
    });
    expect(await loadHintVotes()).toEqual({});
  });

  it('reports a non-object stored value as corrupt', async () => {
    store.set(HINT_VOTES_KEY, '[1, 2, 3]');
    const loaded = await loadHintVotesDetailed();
    expect(loaded.status).toBe('corrupt');
    expect(loaded.votes).toEqual({});
  });

  it('keeps valid vote entries and skips malformed ones', async () => {
    store.set(
      HINT_VOTES_KEY,
      JSON.stringify({ مثلث: { ریاضی: 3, فیزیک: 'many' }, bad: 42, خالی: {} }),
    );
    const loaded = await loadHintVotesDetailed();
    expect(loaded.status).toBe('ok');
    expect(loaded.votes).toEqual({ مثلث: { ریاضی: 3 } });
  });

  it('reports a read failure instead of a silent empty vote set', async () => {
    storageMocks.getItem.mockRejectedValue(new Error('storage unavailable'));
    await expect(loadHintVotesDetailed()).resolves.toEqual({
      votes: {},
      status: 'read-failed',
      corrupt: false,
      readFailed: true,
      error: 'storage unavailable',
    });
  });
});

describe('app setting saves', () => {
  it('saveDetectFromContent persists and reports success', async () => {
    await expect(saveDetectFromContent(true)).resolves.toBe(true);
    expect(store.get(DETECT_KEY)).toBe('1');
  });

  it('saveDetectFromContent reports failure', async () => {
    storageMocks.setItem.mockRejectedValue(new Error('disk full'));
    await expect(saveDetectFromContent(true)).resolves.toBe(false);
  });

  it('saveLibraryUri removes the key for null and reports failure', async () => {
    store.set(LIBRARY_URI_KEY, 'content://library');
    await expect(saveLibraryUri(null)).resolves.toBe(true);
    expect(store.has(LIBRARY_URI_KEY)).toBe(false);

    storageMocks.removeItem.mockRejectedValue(new Error('disk full'));
    await expect(saveLibraryUri(null)).resolves.toBe(false);
  });

  it('saveHintVotes reports failure', async () => {
    storageMocks.setItem.mockRejectedValue(new Error('disk full'));
    await expect(saveHintVotes({ مثلث: { ریاضی: 1 } })).resolves.toBe(false);
  });
});

describe('hint vote parsing safety', () => {
  it('does not treat prototype property names as own votes', async () => {
    store.set(
      HINT_VOTES_KEY,
      '{"__proto__": {"polluted": 2}, "مثلث": {"__proto__": 3, "ریاضی": 1}}',
    );
    const loaded = await loadHintVotesDetailed();
    expect(loaded.votes).toEqual({ مثلث: { ریاضی: 1 } });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
