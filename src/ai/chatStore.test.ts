import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

import { autoTitle, parseAiChats } from './chatStore';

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
          externalDirUri: 'content://tree/x',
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
    expect(chats[0].externalDirUri).toBe('content://tree/x');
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
