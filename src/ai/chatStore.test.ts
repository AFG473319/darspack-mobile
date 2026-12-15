import { describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  autoTitle,
  parseAiChats,
  saveAiChats,
  settleDanglingToolCalls,
  trimMessagesToTurnBoundary,
} from './chatStore';
import type { AiChat, AiChatMessage } from './types';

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
});

describe('autoTitle', () => {
  it('takes the first line, trimmed', () => {
    expect(autoTitle('\n\n  فصل ۳ ریاضی را پیدا کن  \nخط دوم')).toBe('فصل ۳ ریاضی را پیدا کن');
  });

  it('caps length without splitting surrogates', () => {
    const title = autoTitle('ا'.repeat(80));
    expect(Array.from(title).length).toBeLessThanOrEqual(49);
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

  it('returns true and persists the fileRefId reference', async () => {
    const setItemMock = AsyncStorage.setItem as unknown as Mock;
    setItemMock.mockClear();
    await expect(saveAiChats([chat])).resolves.toBe(true);
    const storedText = setItemMock.mock.calls[0][1] as string;
    expect(parseAiChats(storedText)[0].messages[0].fileRefId).toBe(9);
  });

  it('returns false instead of throwing when storage fails', async () => {
    const setItemMock = AsyncStorage.setItem as unknown as Mock;
    setItemMock.mockRejectedValueOnce(new Error('disk full'));
    await expect(saveAiChats([chat])).resolves.toBe(false);
  });
});
