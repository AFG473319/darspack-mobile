import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const mockStore = new Map<string, string>();
const mockFailure = { method: '', keyIncludes: '' };

vi.mock('@react-native-async-storage/async-storage', () => {
  const shouldFail = (method: string, key?: string): boolean =>
    mockFailure.method === method &&
    (!mockFailure.keyIncludes || !key || key.includes(mockFailure.keyIncludes));
  return {
    default: {
      getItem: vi.fn(async (key: string) => {
        if (shouldFail('getItem', key)) throw new Error(`getItem failed for ${key}`);
        return mockStore.get(key) ?? null;
      }),
      setItem: vi.fn(async (key: string, value: string) => {
        if (shouldFail('setItem', key)) throw new Error(`setItem failed for ${key}`);
        mockStore.set(key, value);
      }),
      removeItem: vi.fn(async (key: string) => {
        if (shouldFail('removeItem', key)) throw new Error(`removeItem failed for ${key}`);
        mockStore.delete(key);
      }),
      getAllKeys: vi.fn(async () => {
        if (shouldFail('getAllKeys')) throw new Error('getAllKeys failed');
        return Array.from(mockStore.keys());
      }),
      multiGet: vi.fn(async (keys: readonly string[]) => {
        if (shouldFail('multiGet', keys[0])) throw new Error('multiGet failed');
        return keys.map((key) => [key, mockStore.get(key) ?? null] as [string, string | null]);
      }),
      multiSet: vi.fn(async (pairs: ReadonlyArray<readonly [string, string]>) => {
        if (shouldFail('multiSet', pairs[0]?.[0])) throw new Error('multiSet failed');
        for (const [key, value] of pairs) mockStore.set(key, value);
      }),
      multiRemove: vi.fn(async (keys: readonly string[]) => {
        if (shouldFail('multiRemove', keys[0])) throw new Error('multiRemove failed');
        for (const key of keys) mockStore.delete(key);
      }),
    },
  };
});

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  autoTitle,
  deleteAiChat,
  loadAiChats,
  loadAiChatsDetailed,
  preserveRawChatSnapshot,
  parseAiChats,
  saveAiChat,
  saveAiChats,
  settleDanglingToolCalls,
  trimMessagesToTurnBoundary,
} from './chatStore';
import type { AiChat, AiChatMessage } from './types';

interface StorageMock {
  getItem: Mock;
  setItem: Mock;
  removeItem: Mock;
  getAllKeys: Mock;
  multiGet: Mock;
  multiSet: Mock;
  multiRemove: Mock;
}

const storage = AsyncStorage as unknown as StorageMock;

const LEGACY_KEY = 'darspack.aiChats.v1';
const INDEX_KEY = 'darspack.aiChats.index.v2';
const CORRUPT_KEY = 'darspack.aiChats.corrupt.v2';
const chatKey = (id: string): string => `darspack.aiChat.v2.${encodeURIComponent(id)}`;

function failOn(method: string, keyIncludes = ''): void {
  mockFailure.method = method;
  mockFailure.keyIncludes = keyIncludes;
}

function makeChat(overrides: Partial<AiChat> = {}): AiChat {
  return {
    id: 'c1',
    title: 'تست',
    createdAt: 1,
    updatedAt: 2,
    tier: null,
    messages: [{ id: 'm1', role: 'user', content: 'سلام', ts: 1 }],
    ...overrides,
  };
}

function seedEntry(chat: AiChat): void {
  mockStore.set(chatKey(chat.id), JSON.stringify(chat));
}

function seedIndex(entries: ReadonlyArray<{ id: string; updatedAt: number }>): void {
  mockStore.set(INDEX_KEY, JSON.stringify({ version: 2, entries }));
}

function seedStored(...chats: AiChat[]): void {
  for (const chat of chats) seedEntry(chat);
  seedIndex(chats.map((chat) => ({ id: chat.id, updatedAt: chat.updatedAt })));
}

function storedIndexIds(): string[] {
  const raw = mockStore.get(INDEX_KEY);
  if (!raw) return [];
  const parsed = JSON.parse(raw) as { entries: Array<{ id: string }> };
  return parsed.entries.map((entry) => entry.id);
}

function storedEntry(id: string): AiChat {
  return JSON.parse(mockStore.get(chatKey(id)) as string) as AiChat;
}

function longMessages(): AiChatMessage[] {
  return [
    {
      id: 'a1',
      role: 'assistant',
      ts: 1,
      toolCalls: [{ id: 't1', name: 'search_files', args: {} }],
    },
    { id: 'r1', role: 'tool', toolCallId: 't1', name: 'search_files', content: '{}', ts: 2 },
    ...Array.from({ length: 399 }, (_, i) => ({
      id: `u${i}`,
      role: 'user' as const,
      content: 'x',
      ts: 3 + i,
    })),
  ];
}

beforeEach(() => {
  mockStore.clear();
  mockFailure.method = '';
  mockFailure.keyIncludes = '';
  vi.clearAllMocks();
});

describe('parseAiChats', () => {
  it('parses valid chats and skips malformed entries', () => {
    const text = JSON.stringify({
      chats: [
        {
          id: 'c1',
          title: 'ریاضی',
          createdAt: 100,
          updatedAt: 200,
          tier: 'auto',
          messages: [
            { id: 'm1', role: 'user', content: 'سلام', ts: 1 },
            {
              id: 'm2',
              role: 'assistant',
              content: '',
              ts: 2,
              toolCalls: [{ id: 't1', name: 'search_files', args: { query: 'ریاضی' } }],
            },
            { id: 'm3', role: 'tool', toolCallId: 't1', name: 'search_files', content: '{"count":0}', ts: 3 },
          ],
        },
        { id: 'bad', createdAt: 'nope' },
        null,
      ],
    });
    const chats = parseAiChats(text);
    expect(chats).toHaveLength(1);
    expect(chats[0].tier).toBe('auto');
    expect(chats[0].messages[1].toolCalls?.[0].name).toBe('search_files');
  });

  it('reads garbage as no chats', () => {
    expect(parseAiChats(null)).toEqual([]);
    expect(parseAiChats('not json')).toEqual([]);
    expect(parseAiChats('{"x":1}')).toEqual([]);
  });

  it('invalid tier falls back to null (global default)', () => {
    const chats = parseAiChats(
      JSON.stringify({ chats: [{ id: 'c', createdAt: 1, tier: 'yolo', messages: [] }] }),
    );
    expect(chats[0].tier).toBeNull();
    expect(chats[0].title).toBe('گفتگوی تازه');
  });

  it('keeps a finite fileRefId and drops invalid ones', () => {
    const chats = parseAiChats(
      JSON.stringify({
        chats: [
          {
            id: 'c',
            createdAt: 1,
            messages: [
              { id: 'm1', role: 'tool', toolCallId: 't1', content: '{}', fileRefId: 42, ts: 1 },
              { id: 'm2', role: 'assistant', content: 'x', fileRefId: '42', ts: 2 },
              { id: 'm3', role: 'assistant', content: 'y', ts: 3 },
            ],
          },
        ],
      }),
    );
    expect(chats[0].messages[0].fileRefId).toBe(42);
    expect(chats[0].messages[1].fileRefId).toBeUndefined();
    expect(chats[0].messages[2].fileRefId).toBeUndefined();
  });

  it('keeps the first of duplicate ids', () => {
    const chats = parseAiChats(
      JSON.stringify({
        chats: [
          { id: 'c', title: 'اول', createdAt: 1, updatedAt: 10, messages: [] },
          { id: 'c', title: 'دوم', createdAt: 1, updatedAt: 99, messages: [] },
        ],
      }),
    );
    expect(chats).toHaveLength(1);
    expect(chats[0].title).toBe('اول');
  });
});

describe('settleDanglingToolCalls', () => {
  const chat: AiChat = {
    id: 'c1',
    title: 'تست',
    createdAt: 0,
    updatedAt: 0,
    tier: null,
    messages: [
      { id: 'm1', role: 'user', content: 'hi', ts: 1 },
      {
        id: 'm2',
        role: 'assistant',
        content: '',
        ts: 2,
        toolCalls: [
          { id: 't1', name: 'search_files', args: {} },
          { id: 't2', name: 'get_file', args: { id: 1 } },
        ],
      },
      { id: 'm3', role: 'tool', toolCallId: 't1', name: 'search_files', content: '{"count":0}', ts: 3 },
    ],
  };

  it('inserts an interrupted result for the unanswered call, in place', () => {
    const settled = settleDanglingToolCalls([chat]);
    expect(settled).not.toBe([chat]);
    expect(settled[0].messages).toHaveLength(4);
    const inserted = settled[0].messages[3];
    expect(inserted.role).toBe('tool');
    expect(inserted.toolCallId).toBe('t2');
    expect(inserted.content).toContain('interrupted');
  });

  it('returns the same array when nothing dangles', () => {
    const complete: AiChat = {
      ...chat,
      messages: [
        ...chat.messages,
        { id: 'm4', role: 'tool', toolCallId: 't2', name: 'get_file', content: '{}', ts: 4 },
      ],
    };
    const input = [complete];
    expect(settleDanglingToolCalls(input)).toBe(input);
  });

  it('drops orphan and duplicate tool results and emits one result per call', () => {
    const messy: AiChat = {
      ...chat,
      messages: [
        { id: 'm0', role: 'tool', toolCallId: 'orphan', name: 'get_file', content: '{}', ts: 0 },
        ...chat.messages,
        { id: 'm3', role: 'tool', toolCallId: 't1', name: 'search_files', content: '{"count":0}', ts: 3 },
        { id: 'm4', role: 'tool', name: 'unknown', content: '{}', ts: 4 },
      ],
    };
    const settled = settleDanglingToolCalls([messy])[0].messages;
    expect(settled.filter((m) => m.role === 'tool').map((m) => m.toolCallId)).toEqual(['t1', 't2']);
  });
});

describe('autoTitle', () => {
  it('takes the first line, trimmed', () => {
    expect(autoTitle('\n\n  فصل ۳ ریاضی را پیدا کن  \nخط دوم')).toBe('فصل ۳ ریاضی را پیدا کن');
  });

  it('caps length without splitting surrogates', () => {
    const title = autoTitle('ا'.repeat(80));
    expect(Array.from(title).length).toBeLessThanOrEqual(49);
  });

  it('strips bidi and control characters from the title', () => {
    expect(autoTitle('سلام\u202E دنیا\u200F')).toBe('سلام دنیا');
    expect(autoTitle('\u202E\u200F')).toBe('گفتگوی تازه');
  });
});

describe('trimMessagesToTurnBoundary', () => {
  const messages: AiChatMessage[] = [
    { id: 'm1', role: 'user', content: 'old', ts: 1 },
    {
      id: 'm2',
      role: 'assistant',
      ts: 2,
      toolCalls: [{ id: 't1', name: 'search_files', args: {} }],
    },
    { id: 'm3', role: 'tool', toolCallId: 't1', name: 'search_files', content: '{}', ts: 3 },
    { id: 'm4', role: 'user', content: 'next', ts: 4 },
    {
      id: 'm5',
      role: 'assistant',
      ts: 5,
      toolCalls: [{ id: 't2', name: 'get_file', args: {} }],
    },
    { id: 'm6', role: 'tool', toolCallId: 't2', name: 'get_file', content: '{}', ts: 6 },
    { id: 'm7', role: 'assistant', content: 'done', ts: 7 },
  ];

  it('drops a leading orphan tool result left by the cut', () => {
    // A cap of 5 starts the window at m3, whose assistant turn was cut away.
    expect(trimMessagesToTurnBoundary(messages, 5).map((m) => m.id)).toEqual([
      'm4',
      'm5',
      'm6',
      'm7',
    ]);
  });

  it('drops a run of orphan tool results', () => {
    const twoResults: AiChatMessage[] = [
      { id: 'a1', role: 'user', content: 'q', ts: 1 },
      {
        id: 'a2',
        role: 'assistant',
        ts: 2,
        toolCalls: [
          { id: 't1', name: 'search_files', args: {} },
          { id: 't2', name: 'get_file', args: {} },
        ],
      },
      { id: 'a3', role: 'tool', toolCallId: 't1', name: 'search_files', content: '{}', ts: 3 },
      { id: 'a4', role: 'tool', toolCallId: 't2', name: 'get_file', content: '{}', ts: 4 },
      { id: 'a5', role: 'user', content: 'next', ts: 5 },
      { id: 'a6', role: 'assistant', content: 'answer', ts: 6 },
    ];
    expect(trimMessagesToTurnBoundary(twoResults, 4).map((m) => m.id)).toEqual(['a5', 'a6']);
  });

  it('keeps an assistant turn the cut lands on, with its results', () => {
    expect(trimMessagesToTurnBoundary(messages, 3).map((m) => m.id)).toEqual(['m5', 'm6', 'm7']);
  });

  it('leaves a normal history unchanged when it fits under the cap', () => {
    expect(trimMessagesToTurnBoundary(messages, 400)).toEqual(messages);
    expect(trimMessagesToTurnBoundary(messages, messages.length).map((m) => m.id)).toEqual(
      messages.map((m) => m.id),
    );
  });

  it('returns an empty list for a non-positive cap', () => {
    expect(trimMessagesToTurnBoundary(messages, 0)).toEqual([]);
  });

  it('applies the boundary trim when parsing stored chats', () => {
    const stored = [
      {
        id: 'a1',
        role: 'assistant',
        ts: 1,
        toolCalls: [{ id: 't1', name: 'search_files', args: {} }],
      },
      { id: 'r1', role: 'tool', toolCallId: 't1', name: 'search_files', content: '{}', ts: 2 },
      ...Array.from({ length: 399 }, (_, i) => ({
        id: `u${i}`,
        role: 'user',
        content: 'x',
        ts: 3 + i,
      })),
    ];
    const chats = parseAiChats(
      JSON.stringify({ chats: [{ id: 'c', createdAt: 1, messages: stored }] }),
    );
    expect(chats[0].messages).toHaveLength(399);
    expect(chats[0].messages[0].id).toBe('u0');
    expect(chats[0].messages[0].role).toBe('user');
  });
});

describe('loadAiChatsDetailed', () => {
  it('reports a fresh store when nothing is stored', async () => {
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('fresh');
    expect(result.chats).toEqual([]);
    expect(result.corrupt).toBe(false);
    expect(result.readErrors).toEqual([]);
    expect(result.migrated).toBe(false);
    expect(result.recovered).toBe(false);
  });

  it('reports ok for a valid index with no chats', async () => {
    seedIndex([]);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('ok');
    expect(result.chats).toEqual([]);
  });

  it('orders chats by updatedAt descending regardless of index order', async () => {
    seedEntry(makeChat({ id: 'c1', updatedAt: 10 }));
    seedEntry(makeChat({ id: 'c2', updatedAt: 30 }));
    seedEntry(makeChat({ id: 'c3', updatedAt: 20 }));
    seedIndex([
      { id: 'c1', updatedAt: 10 },
      { id: 'c3', updatedAt: 20 },
      { id: 'c2', updatedAt: 30 },
    ]);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('ok');
    expect(result.chats.map((chat) => chat.id)).toEqual(['c2', 'c3', 'c1']);
  });

  it('dedupes repeated ids in the index', async () => {
    seedEntry(makeChat({ id: 'c1' }));
    seedIndex([
      { id: 'c1', updatedAt: 2 },
      { id: 'c1', updatedAt: 2 },
    ]);
    const result = await loadAiChatsDetailed();
    expect(result.chats.map((chat) => chat.id)).toEqual(['c1']);
  });

  it('distinguishes an index read failure from an empty store', async () => {
    seedStored(makeChat());
    failOn('getItem', INDEX_KEY);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('error');
    expect(result.chats).toEqual([]);
    expect(result.corrupt).toBe(false);
    expect(result.readErrors).toHaveLength(1);
    expect(result.readErrors[0]).toContain(INDEX_KEY);
  });

  it('distinguishes a legacy read failure from an empty store', async () => {
    seedStored(makeChat());
    failOn('getItem', LEGACY_KEY);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('error');
    expect(result.chats).toEqual([]);
    expect(result.readErrors[0]).toContain(LEGACY_KEY);
  });

  it('reports an entry read failure as error, not as an empty ok load', async () => {
    seedStored(makeChat());
    failOn('multiGet');
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('error');
    expect(result.chats).toEqual([]);
    expect(result.readErrors).toEqual(['multiGet failed']);
  });

  it('reports a key scan failure as error while keeping the chats it read', async () => {
    seedStored(makeChat({ id: 'c1' }), makeChat({ id: 'c2', updatedAt: 5 }));
    failOn('getAllKeys');
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('error');
    expect(result.chats.map((chat) => chat.id)).toEqual(['c2', 'c1']);
    expect(result.readErrors).toEqual(['getAllKeys failed']);
  });
});

describe('legacy migration', () => {
  it('migrates the single-blob store to per-chat keys and drops the legacy key', async () => {
    const older = makeChat({ id: 'c1', updatedAt: 10 });
    const newer = makeChat({ id: 'c2', updatedAt: 20 });
    mockStore.set(LEGACY_KEY, JSON.stringify({ chats: [older, newer] }));

    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('ok');
    expect(result.migrated).toBe(true);
    expect(result.chats.map((chat) => chat.id)).toEqual(['c2', 'c1']);
    expect(mockStore.has(LEGACY_KEY)).toBe(false);
    expect(storedEntry('c1').id).toBe('c1');
    expect(storedEntry('c2').id).toBe('c2');
    expect(storedIndexIds()).toEqual(['c2', 'c1']);

    const second = await loadAiChatsDetailed();
    expect(second.status).toBe('ok');
    expect(second.migrated).toBe(false);
    expect(second.chats.map((chat) => chat.id)).toEqual(['c2', 'c1']);
  });

  it('loads healthy legacy chats and reports the skipped malformed entries', async () => {
    const good = makeChat({ id: 'c1' });
    mockStore.set(
      LEGACY_KEY,
      JSON.stringify({ chats: [good, { id: 'bad', createdAt: 'nope' }, null] }),
    );
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('corrupt');
    expect(result.corrupt).toBe(true);
    expect(result.migrated).toBe(true);
    expect(result.chats.map((chat) => chat.id)).toEqual(['c1']);
    expect(mockStore.has(LEGACY_KEY)).toBe(false);
    expect(storedEntry('c1').id).toBe('c1');
  });

  it('quarantines an unreadable legacy blob instead of discarding it silently', async () => {
    mockStore.set(LEGACY_KEY, 'not json');
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('corrupt');
    expect(result.chats).toEqual([]);
    expect(result.migrated).toBe(false);
    expect(mockStore.get(CORRUPT_KEY)).toBe('not json');
    expect(mockStore.has(LEGACY_KEY)).toBe(false);
  });

  it('merges legacy chats that are missing from a v2 index', async () => {
    seedStored(makeChat({ id: 'c2', updatedAt: 20 }));
    mockStore.set(
      LEGACY_KEY,
      JSON.stringify({ chats: [makeChat({ id: 'c1', updatedAt: 10 })] }),
    );
    const result = await loadAiChatsDetailed();
    expect(result.chats.map((chat) => chat.id)).toEqual(['c2', 'c1']);
    expect(result.migrated).toBe(true);
    expect(mockStore.has(LEGACY_KEY)).toBe(false);
    expect(storedIndexIds()).toEqual(['c2', 'c1']);
  });

  it('loadAiChats returns the migrated chats', async () => {
    mockStore.set(LEGACY_KEY, JSON.stringify({ chats: [makeChat({ id: 'c1' })] }));
    const chats = await loadAiChats();
    expect(chats.map((chat) => chat.id)).toEqual(['c1']);
    expect(mockStore.has(LEGACY_KEY)).toBe(false);
  });
});

describe('corruption tolerance and recovery', () => {
  it('skips a corrupt per-chat entry and missing entries, keeping healthy chats', async () => {
    seedEntry(makeChat({ id: 'c1', updatedAt: 30 }));
    mockStore.set(chatKey('c2'), 'not json');
    mockStore.set(chatKey('c3'), JSON.stringify(makeChat({ id: 'other' })));
    seedIndex([
      { id: 'c1', updatedAt: 30 },
      { id: 'c2', updatedAt: 20 },
      { id: 'c3', updatedAt: 10 },
      { id: 'missing', updatedAt: 5 },
    ]);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('corrupt');
    expect(result.corrupt).toBe(true);
    expect(result.readErrors).toEqual([]);
    expect(result.chats.map((chat) => chat.id)).toEqual(['c1']);
  });

  it('rebuilds a missing index from the per-chat keys', async () => {
    seedEntry(makeChat({ id: 'c1', updatedAt: 10 }));
    seedEntry(makeChat({ id: 'c2', updatedAt: 20 }));
    mockStore.set('unrelated.app.key', 'value');

    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('ok');
    expect(result.recovered).toBe(true);
    expect(result.chats.map((chat) => chat.id)).toEqual(['c2', 'c1']);
    expect(storedIndexIds()).toEqual(['c2', 'c1']);

    const second = await loadAiChatsDetailed();
    expect(second.status).toBe('ok');
    expect(second.recovered).toBe(false);
  });

  it('recovers a per-chat key that is not referenced by the index', async () => {
    seedEntry(makeChat({ id: 'c1', updatedAt: 10 }));
    seedEntry(makeChat({ id: 'c2', updatedAt: 20 }));
    seedIndex([{ id: 'c1', updatedAt: 10 }]);

    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('ok');
    expect(result.recovered).toBe(true);
    expect(result.chats.map((chat) => chat.id)).toEqual(['c2', 'c1']);
    expect(storedIndexIds()).toEqual(['c2', 'c1']);
  });

  it('quarantines an unreadable index and rebuilds it from the per-chat keys', async () => {
    seedEntry(makeChat({ id: 'c1', updatedAt: 10 }));
    seedEntry(makeChat({ id: 'c2', updatedAt: 20 }));
    mockStore.set(INDEX_KEY, 'corrupt-index');

    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('corrupt');
    expect(result.recovered).toBe(true);
    expect(result.chats.map((chat) => chat.id)).toEqual(['c2', 'c1']);
    expect(mockStore.get(CORRUPT_KEY)).toBe('corrupt-index');
    expect(storedIndexIds()).toEqual(['c2', 'c1']);
  });

  it('keeps the healthy ids when some index entries are malformed', async () => {
    seedEntry(makeChat({ id: 'c1' }));
    mockStore.set(
      INDEX_KEY,
      JSON.stringify({ version: 2, entries: [{ id: 'c1', updatedAt: 2 }, { nope: true }, 7] }),
    );
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('corrupt');
    expect(result.chats.map((chat) => chat.id)).toEqual(['c1']);
  });
});

describe('saveAiChats', () => {
  const chat: AiChat = {
    id: 'c1',
    title: 'تست',
    createdAt: 1,
    updatedAt: 2,
    tier: null,
    messages: [
      {
        id: 'm1',
        role: 'tool',
        toolCallId: 't1',
        name: 'read_file_content',
        content: '{}',
        fileRefId: 9,
        ts: 1,
      },
    ],
  };

  it('persists per-chat entries and the index, never the legacy blob', async () => {
    await expect(saveAiChats([chat])).resolves.toBe(true);
    expect(mockStore.has(LEGACY_KEY)).toBe(false);
    expect(storedEntry('c1').messages[0].fileRefId).toBe(9);
    expect(storedIndexIds()).toEqual(['c1']);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('ok');
    expect(result.chats[0].messages[0].fileRefId).toBe(9);
  });

  it('removes the legacy key and stale per-chat keys for chats no longer in the set', async () => {
    seedStored(makeChat({ id: 'c1' }), makeChat({ id: 'c2', updatedAt: 5 }));
    mockStore.set(LEGACY_KEY, JSON.stringify({ chats: [] }));
    await expect(saveAiChats([makeChat({ id: 'c1', title: 'مانده' })])).resolves.toBe(true);
    expect(mockStore.has(chatKey('c2'))).toBe(false);
    expect(mockStore.has(LEGACY_KEY)).toBe(false);
    expect(storedIndexIds()).toEqual(['c1']);
    expect(storedEntry('c1').title).toBe('مانده');
  });

  it('dedupes duplicate ids in the input set', async () => {
    const first = makeChat({ id: 'c1', title: 'اول' });
    const second = makeChat({ id: 'c1', title: 'دوم', updatedAt: 99 });
    await expect(saveAiChats([first, second])).resolves.toBe(true);
    expect(storedIndexIds()).toEqual(['c1']);
    expect(storedEntry('c1').title).toBe('اول');
  });

  it('returns false instead of throwing when storage fails', async () => {
    failOn('multiSet');
    await expect(saveAiChats([chat])).resolves.toBe(false);
    expect(mockStore.has(INDEX_KEY)).toBe(false);
  });

  it('returns false when the existing keys cannot be scanned', async () => {
    failOn('getAllKeys');
    await expect(saveAiChats([chat])).resolves.toBe(false);
    expect(mockStore.has(INDEX_KEY)).toBe(false);
  });

  it('trims over-cap histories to the turn boundary on save', async () => {
    const big = makeChat({ id: 'c1', messages: longMessages() });
    await expect(saveAiChats([big])).resolves.toBe(true);
    const stored = storedEntry('c1');
    expect(stored.messages).toHaveLength(399);
    expect(stored.messages[0].id).toBe('u0');
    expect(stored.messages[0].role).toBe('user');
  });

  it('strips transient file bytes on bulk save', async () => {
    const withFile = makeChat({
      messages: [
        {
          id: 'm1',
          role: 'tool',
          toolCallId: 't1',
          name: 'read_file_content',
          content: '{}',
          fileRefId: 9,
          ts: 1,
          filePart: {
            fileId: 9,
            name: 'a.pdf',
            mimeType: 'application/pdf',
            dataBase64: 'RAWBYTES',
          },
        },
      ],
    });
    await expect(saveAiChats([withFile])).resolves.toBe(true);
    const raw = mockStore.get(chatKey('c1')) as string;
    expect(raw).not.toContain('RAWBYTES');
    expect(raw).not.toContain('filePart');
    expect(storedEntry('c1').messages[0].fileRefId).toBe(9);
    expect(storedEntry('c1').messages[0].filePart).toBeUndefined();
  });
});

describe('saveAiChat and deleteAiChat', () => {
  it('writes only the chat entry and the index when saving one chat', async () => {
    seedStored(makeChat({ id: 'c1', title: 'قدیمی' }), makeChat({ id: 'c2', updatedAt: 5 }));
    const otherBefore = mockStore.get(chatKey('c2'));
    vi.clearAllMocks();

    const updated = makeChat({ id: 'c1', title: 'تازه', updatedAt: 50 });
    await expect(saveAiChat(updated)).resolves.toBe(true);

    expect(storage.multiSet.mock.calls).toEqual([]);
    expect(storage.multiRemove.mock.calls).toEqual([]);
    expect(storage.setItem.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      chatKey('c1'),
      INDEX_KEY,
    ]);
    expect(mockStore.get(chatKey('c2'))).toBe(otherBefore);
    expect(storedEntry('c1').title).toBe('تازه');
    expect(storedIndexIds()).toEqual(['c1', 'c2']);
  });

  it('adds a new chat to the index without rewriting the other entries', async () => {
    seedStored(makeChat({ id: 'c1' }));
    const before = mockStore.get(chatKey('c1'));
    await expect(saveAiChat(makeChat({ id: 'c2', updatedAt: 9 }))).resolves.toBe(true);
    expect(mockStore.get(chatKey('c1'))).toBe(before);
    expect(storedIndexIds()).toEqual(['c2', 'c1']);
  });

  it('keeps existing per-chat keys in the index when the index is missing', async () => {
    seedEntry(makeChat({ id: 'c1', updatedAt: 10 }));
    const before = mockStore.get(chatKey('c1'));
    await expect(saveAiChat(makeChat({ id: 'c2', updatedAt: 20 }))).resolves.toBe(true);
    expect(mockStore.get(chatKey('c1'))).toBe(before);
    expect(storedIndexIds()).toEqual(['c2', 'c1']);
  });

  it('returns false and leaves the index untouched when the entry write fails', async () => {
    seedStored(makeChat({ id: 'c1', title: 'قدیمی' }));
    const indexBefore = mockStore.get(INDEX_KEY);
    const entryBefore = mockStore.get(chatKey('c1'));
    failOn('setItem', chatKey('c1'));
    await expect(saveAiChat(makeChat({ id: 'c1', title: 'تازه' }))).resolves.toBe(false);
    expect(mockStore.get(INDEX_KEY)).toBe(indexBefore);
    expect(mockStore.get(chatKey('c1'))).toBe(entryBefore);
  });

  it('round-trips a chat id that needs key encoding', async () => {
    const chat = makeChat({ id: 'a/b c', updatedAt: 3 });
    await expect(saveAiChat(chat)).resolves.toBe(true);
    expect(mockStore.has(chatKey('a/b c'))).toBe(true);
    const result = await loadAiChatsDetailed();
    expect(result.chats.map((loaded) => loaded.id)).toEqual(['a/b c']);
  });

  it('trims over-cap histories on single-chat save', async () => {
    await expect(saveAiChat(makeChat({ messages: longMessages() }))).resolves.toBe(true);
    const stored = storedEntry('c1');
    expect(stored.messages).toHaveLength(399);
    expect(stored.messages[0].id).toBe('u0');
  });

  it('strips transient file bytes on single-chat save', async () => {
    const chat = makeChat({
      messages: [
        {
          id: 'm1',
          role: 'tool',
          toolCallId: 't1',
          name: 'read_file_content',
          content: '{}',
          fileRefId: 9,
          ts: 1,
          filePart: {
            fileId: 9,
            name: 'a.pdf',
            mimeType: 'application/pdf',
            dataBase64: 'RAWBYTES',
          },
        },
      ],
    });
    await expect(saveAiChat(chat)).resolves.toBe(true);
    const raw = mockStore.get(chatKey('c1')) as string;
    expect(raw).not.toContain('RAWBYTES');
    expect(raw).not.toContain('filePart');
    const loaded = await loadAiChatsDetailed();
    expect(loaded.chats[0].messages[0].fileRefId).toBe(9);
    expect(loaded.chats[0].messages[0].filePart).toBeUndefined();
  });

  it('rejects a chat without a usable id', async () => {
    await expect(saveAiChat(makeChat({ id: '' }))).resolves.toBe(false);
    expect(storage.setItem.mock.calls).toEqual([]);
  });

  it('deletes only the target entry and its index id', async () => {
    seedStored(makeChat({ id: 'c1' }), makeChat({ id: 'c2', updatedAt: 5 }));
    const otherBefore = mockStore.get(chatKey('c2'));
    vi.clearAllMocks();

    await expect(deleteAiChat('c1')).resolves.toBe(true);
    expect(mockStore.has(chatKey('c1'))).toBe(false);
    expect(mockStore.get(chatKey('c2'))).toBe(otherBefore);
    expect(storedIndexIds()).toEqual(['c2']);
    expect(storage.removeItem.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      chatKey('c1'),
    ]);
    expect(storage.setItem.mock.calls.map((call: unknown[]) => call[0])).toEqual([INDEX_KEY]);
  });

  it('deleting an unknown id leaves the stored chats intact', async () => {
    seedStored(makeChat({ id: 'c1' }));
    await expect(deleteAiChat('nope')).resolves.toBe(true);
    expect(storedEntry('c1').id).toBe('c1');
    expect(storedIndexIds()).toEqual(['c1']);
  });

  it('returns false for an empty id without writing', async () => {
    await expect(deleteAiChat('')).resolves.toBe(false);
    expect(storage.setItem.mock.calls).toEqual([]);
    expect(storage.removeItem.mock.calls).toEqual([]);
  });

  it('returns false when the entry removal fails, keeping the index', async () => {
    seedStored(makeChat({ id: 'c1' }));
    const indexBefore = mockStore.get(INDEX_KEY);
    failOn('removeItem', chatKey('c1'));
    await expect(deleteAiChat('c1')).resolves.toBe(false);
    expect(mockStore.has(chatKey('c1'))).toBe(true);
    expect(mockStore.get(INDEX_KEY)).toBe(indexBefore);
  });
});

describe('serialized writes', () => {
  it('keeps both index entries for concurrent single-chat saves', async () => {
    const first = makeChat({ id: 'a', updatedAt: 10 });
    const second = makeChat({ id: 'b', updatedAt: 20 });
    await expect(Promise.all([saveAiChat(first), saveAiChat(second)])).resolves.toEqual([
      true,
      true,
    ]);
    expect(storedIndexIds()).toHaveLength(2);
    expect(storedIndexIds()).toEqual(expect.arrayContaining(['a', 'b']));
    const loaded = await loadAiChatsDetailed();
    expect(loaded.status).toBe('ok');
    expect(loaded.chats.map((chat) => chat.id)).toEqual(['b', 'a']);
  });

  it('applies concurrent updates to the same chat in call order', async () => {
    const v1 = makeChat({ id: 'c1', title: 'one', updatedAt: 10 });
    const v2 = makeChat({ id: 'c1', title: 'two', updatedAt: 11 });
    await expect(Promise.all([saveAiChat(v1), saveAiChat(v2)])).resolves.toEqual([true, true]);
    expect(storedEntry('c1').title).toBe('two');
  });

  it('ends deleted when a delete is queued after a save in the same batch', async () => {
    const chat = makeChat({ id: 'c1' });
    await expect(Promise.all([saveAiChat(chat), deleteAiChat('c1')])).resolves.toEqual([
      true,
      true,
    ]);
    expect(mockStore.has(chatKey('c1'))).toBe(false);
    const loaded = await loadAiChatsDetailed();
    expect(loaded.chats).toEqual([]);
  });

  it('serializes a bulk save after a single-chat save', async () => {
    const single = makeChat({ id: 'single', updatedAt: 30 });
    const bulked = makeChat({ id: 'bulk', updatedAt: 40 });
    await expect(Promise.all([saveAiChat(single), saveAiChats([bulked])])).resolves.toEqual([
      true,
      true,
    ]);
    const loaded = await loadAiChatsDetailed();
    expect(loaded.chats.map((chat) => chat.id)).toEqual(['bulk']);
  });

  it('resolves false instead of rejecting when a queued write fails', async () => {
    failOn('setItem', chatKey('c1'));
    await expect(saveAiChat(makeChat({ id: 'c1' }))).resolves.toBe(false);
    failOn('removeItem', chatKey('c1'));
    await expect(deleteAiChat('c1')).resolves.toBe(false);
  });
});

describe('chat hardening for interrupted deletes, oversized saves and repair snapshots', () => {
  it('treats an index id with a missing chat key as a stale index entry and repairs the index', async () => {
    seedEntry(makeChat({ id: 'c1' }));
    seedIndex([
      { id: 'c1', updatedAt: 2 },
      { id: 'gone', updatedAt: 1 },
    ]);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('ok');
    expect(result.chats.map((c) => c.id)).toEqual(['c1']);
    const index = JSON.parse(mockStore.get(INDEX_KEY) as string) as { entries: Array<{ id: string }> };
    expect(index.entries.map((e) => e.id)).toEqual(['c1']);
  });

  it('quarantines an unreadable per-chat entry so later bulk saves cannot erase it silently', async () => {
    seedEntry(makeChat({ id: 'c1' }));
    mockStore.set(chatKey('broken'), '{not valid json');
    seedIndex([
      { id: 'c1', updatedAt: 2 },
      { id: 'broken', updatedAt: 1 },
    ]);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('corrupt');
    expect(mockStore.get(CORRUPT_KEY)).toBe('{not valid json');
  });

  it('preserves pre-trim raw history in quarantine when a stored chat exceeds the message cap', async () => {
    const longMessages = Array.from({ length: 405 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg ${i}`,
      ts: i,
    }));
    mockStore.set(
      chatKey('c1'),
      JSON.stringify({ ...makeChat({ id: 'c1' }), messages: longMessages }),
    );
    seedIndex([{ id: 'c1', updatedAt: 2 }]);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('ok');
    expect(result.chats[0]?.messages).toHaveLength(400);
    expect(mockStore.get('darspack.aiChats.repaired.v2')).toContain('msg 0');
  });

  it('refuses to save a single chat above the payload size ceiling', async () => {
    const huge = makeChat({
      id: 'huge',
      messages: [{ id: 'm1', role: 'user', content: 'x'.repeat(1_100_000), ts: 1 }],
    });
    await expect(saveAiChat(huge)).resolves.toBe(false);
    expect(mockStore.has(chatKey('huge'))).toBe(false);
  });

  it('blocks load with error status when corrupt per-chat text cannot be quarantined', async () => {
    mockStore.set(chatKey('broken'), 'unpreservable');
    seedIndex([{ id: 'broken', updatedAt: 1 }]);
    failOn('setItem', CORRUPT_KEY);
    const result = await loadAiChatsDetailed();
    expect(result.status).toBe('error');
    expect(mockStore.get(chatKey('broken'))).toBe('unpreservable');
  });

  it('preserveRawChatSnapshot writes a snapshot under its own key', async () => {
    const chat = makeChat({ id: 'snap' });
    await expect(preserveRawChatSnapshot(chat)).resolves.toBe(true);
    expect(chatKey('snap') && mockStore.has(chatKey('snap'))).toBe(false);
    expect([...mockStore.values()].some((v) => v.includes('"snap"'))).toBe(true);
  });
});
