import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchGoogleModels,
  fetchOpenRouterModels,
  sseDataPayloads,
  toGeminiContents,
  toOpenRouterMessages,
} from './providers';
import type { AiChatMessage } from './types';

const msg = (partial: Partial<AiChatMessage>): AiChatMessage => ({
  id: 'm1',
  role: 'user',
  ts: 0,
  ...partial,
});

describe('toOpenRouterMessages', () => {
  it('maps user/assistant/tool turns with tool_calls', () => {
    const out = toOpenRouterMessages([
      msg({ content: 'سلام' }),
      msg({
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'search_files', args: { query: 'ریاضی' } }],
      }),
      msg({ role: 'tool', toolCallId: 'c1', name: 'search_files', content: '{"count":1}' }),
    ]) as Array<Record<string, any>>;
    expect(out[0].role).toBe('system');
    expect(out[1]).toEqual({ role: 'user', content: 'سلام' });
    expect(out[2].tool_calls[0].function.arguments).toBe('{"query":"ریاضی"}');
    expect(out[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: '{"count":1}' });
  });
});

describe('toGeminiContents', () => {
  it('groups consecutive tool results into one functionResponse turn', () => {
    const out = toGeminiContents([
      msg({ content: 'پیدا کن' }),
      msg({
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'c1', name: 'search_files', args: {} },
          { id: 'c2', name: 'list_subjects', args: {} },
        ],
      }),
      msg({ role: 'tool', toolCallId: 'c1', name: 'search_files', content: '{"count":2}' }),
      msg({ role: 'tool', toolCallId: 'c2', name: 'list_subjects', content: '{"subjects":[]}' }),
      msg({ role: 'assistant', content: 'پیدا شد' }),
    ]) as Array<Record<string, any>>;
    expect(out).toHaveLength(4);
    expect(out[1].role).toBe('model');
    expect(out[1].parts[0].functionCall.name).toBe('search_files');
    expect(out[2].role).toBe('user');
    expect(out[2].parts).toHaveLength(2);
    expect(out[2].parts[0].functionResponse).toMatchObject({
      name: 'search_files',
      id: 'c1',
      response: { result: { count: 2 } },
    });
    expect(out[3]).toEqual({ role: 'model', parts: [{ text: 'پیدا شد' }] });
  });

  it('replays stored geminiParts verbatim (thought signatures)', () => {
    const parts = [
      { text: 'thinking', thoughtSignature: 'abc' },
      { functionCall: { name: 'get_file', args: { id: 3 }, id: 'g1' }, thoughtSignature: 'sig' },
    ];
    const out = toGeminiContents([
      msg({ content: 'x' }),
      msg({ role: 'assistant', content: 'thinking', geminiParts: parts }),
    ]) as Array<Record<string, any>>;
    expect(out[1]).toEqual({ role: 'model', parts });
  });
});

describe('sseDataPayloads', () => {
  it('extracts data lines', () => {
    expect(sseDataPayloads('data: {"a":1}\r\nevent: x\ndata: [DONE]')).toEqual(['{"a":1}', '[DONE]']);
  });
});

describe('model catalogs', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('OpenRouter: keeps tool-capable text models only', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: 'a/tools', name: 'Tools One', supported_parameters: ['tools'], context_length: 128000, architecture: { modality: 'text->text' } },
            { id: 'b/plain', name: 'Plain', supported_parameters: [], context_length: 8000, architecture: { modality: 'text->text' } },
            { id: 'c/vision', name: 'Vision', supported_parameters: ['tools'], context_length: 8000, architecture: { modality: 'multimodal->text' } },
          ],
        }),
      })),
    );
    const models = await fetchOpenRouterModels(null);
    expect(models.map((m) => m.id)).toEqual(['a/tools']);
    expect(models[0].detail).toContain('128,000');
  });

  it('Gemini: paginates and filters by generateContent', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          models: [
            { name: 'models/gemini-x', displayName: 'Gemini X', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1000000 },
            { name: 'models/embed-y', supportedGenerationMethods: ['embedContent'] },
          ],
          nextPageToken: 'tok2',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          models: [{ name: 'models/gemini-z', supportedGenerationMethods: ['generateContent'] }],
        }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const models = await fetchGoogleModels('key');
    expect(models.map((m) => m.id)).toEqual(['gemini-x', 'gemini-z']);
    expect(models[0].label).toBe('Gemini X');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
