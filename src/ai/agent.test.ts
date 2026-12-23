import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockSend = vi.hoisted(() => vi.fn());

vi.mock('./providers', () => ({ sendAiTurn: mockSend }));

import {
  MAX_TOOL_RESULT_CHARS,
  capResultText,
  runAgentTurn,
  stringifyToolResultCapped,
  type AgentEvent,
} from './agent';
import type { AiChatMessage, ToolCall } from './types';

const userMsg: AiChatMessage = { id: 'u1', role: 'user', content: 'hi', ts: 0 };

function turn(text: string, toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = []) {
  return { text, toolCalls };
}

beforeEach(() => {
  mockSend.mockReset();
});

describe('runAgentTurn', () => {
  it('returns a plain text answer with no tools', async () => {
    mockSend.mockResolvedValueOnce(turn('پاسخ'));
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => ({})),
      authorize: vi.fn(async () => true),
    });
    expect(result.stopReason).toBe('done');
    expect(result.appended).toHaveLength(1);
    expect(result.appended[0].content).toBe('پاسخ');
  });

  it('strict tier asks before a write tool and sends denial as a result', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'trash_file', args: { id: 1 } }]))
      .mockResolvedValueOnce(turn('باشد، انجام ندادم'));
    const authorize = vi.fn(async () => false);
    const executeTool = vi.fn(async () => ({ trashed: 1 }));
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'strict',
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(executeTool).not.toHaveBeenCalled();
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain('denied by the user');
    expect(result.stopReason).toBe('done');
  });

  it('full tier never asks, even for erase', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'erase_file', args: { id: 2 } }]))
      .mockResolvedValueOnce(turn('پاک شد'));
    const authorize = vi.fn(async () => true);
    const executeTool = vi.fn(async () => ({ erased: 2 }));
    await runAgentTurn([userMsg], {
      provider: 'google',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool,
      authorize,
    });
    expect(authorize).not.toHaveBeenCalled();
    expect(executeTool).toHaveBeenCalledTimes(1);
  });

  it('auto tier asks for destructive but not for writes', async () => {
    mockSend
      .mockResolvedValueOnce(
        turn('', [
          { id: 'c1', name: 'update_file', args: { id: 1, subject: 'ریاضی' } },
          { id: 'c2', name: 'erase_file', args: { id: 1 } },
        ]),
      )
      .mockResolvedValueOnce(turn('تمام'));
    const authorize = vi.fn(async (_call: ToolCall) => true);
    const executeTool = vi.fn(async () => ({ ok: true }));
    await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'auto',
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(authorize.mock.calls[0]?.[0]?.name).toBe('erase_file');
    expect(executeTool).toHaveBeenCalledTimes(2);
  });

  it('auto tier asks before a bulk update', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'bulk_update_files', args: { ids: [1, 2], subject: 'ریاضی' } }]))
      .mockResolvedValueOnce(turn('تمام'));
    const authorize = vi.fn(async (_call: ToolCall) => true);
    const executeTool = vi.fn(async () => ({ updated: 2 }));
    await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'auto',
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(authorize.mock.calls[0]?.[0]?.name).toBe('bulk_update_files');
    expect(executeTool).toHaveBeenCalledTimes(1);
  });

  it('auto tier asks for the first content read', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'read_file_text', args: { id: 1 } }]))
      .mockResolvedValueOnce(turn('خواندم'));
    const authorize = vi.fn(async () => true);
    const executeTool = vi.fn(async () => ({ text: 'متن' }));
    await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'auto',
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(executeTool).toHaveBeenCalledTimes(1);
  });

  it('auto tier asks again in a new turn even when history already had a content read', async () => {
    const history: AiChatMessage[] = [
      userMsg,
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        ts: 0,
        toolCalls: [{ id: 'prev', name: 'read_file_text', args: { id: 1 } }],
      },
      { id: 't1', role: 'tool', toolCallId: 'prev', name: 'read_file_text', content: '{"text":"قبلی"}', ts: 0 },
      { id: 'u2', role: 'user', content: 'ادامه بده', ts: 0 },
    ];
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'read_file_text', args: { id: 2 } }]))
      .mockResolvedValueOnce(turn('خواندم'));
    const authorize = vi.fn(async () => true);
    const executeTool = vi.fn(async () => ({ text: 'متن' }));
    await runAgentTurn(history, {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'auto',
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(executeTool).toHaveBeenCalledTimes(1);
  });

  it('auto tier asks once for two content reads in the same turn', async () => {
    mockSend
      .mockResolvedValueOnce(
        turn('', [
          { id: 'c1', name: 'read_file_text', args: { id: 1 } },
          { id: 'c2', name: 'read_file_text', args: { id: 2 } },
        ]),
      )
      .mockResolvedValueOnce(turn('خواندم'));
    const authorize = vi.fn(async () => true);
    const executeTool = vi.fn(async () => ({ text: 'متن' }));
    await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'auto',
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(executeTool).toHaveBeenCalledTimes(2);
  });

  it('a denied first content read does not unlock or execute later content reads in the turn', async () => {
    mockSend
      .mockResolvedValueOnce(
        turn('', [
          { id: 'c1', name: 'read_file_text', args: { id: 1 } },
          { id: 'c2', name: 'read_file_content', args: { id: 2 } },
        ]),
      )
      .mockResolvedValueOnce(turn('باشد'));
    const authorize = vi.fn(async () => false);
    const executeTool = vi.fn(async () => ({ text: 'متن' }));
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'auto',
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(executeTool).not.toHaveBeenCalled();
    const denied = result.appended.filter((m) => m.role === 'tool' && (m.content ?? '').includes('denied by the user'));
    expect(denied).toHaveLength(2);
  });

  it('a failed first content read does not unlock the next one', async () => {
    mockSend
      .mockResolvedValueOnce(
        turn('', [
          { id: 'c1', name: 'read_file_text', args: { id: 1 } },
          { id: 'c2', name: 'read_file_text', args: { id: 2 } },
        ]),
      )
      .mockResolvedValueOnce(turn('خواندم'));
    const authorize = vi.fn(async () => true);
    const executeTool = vi
      .fn(async (_call: ToolCall): Promise<unknown> => ({ text: 'متن' }))
      .mockResolvedValueOnce({ error: 'stored copy is not on the phone' });
    await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'auto',
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(executeTool).toHaveBeenCalledTimes(2);
  });

  it('a denial binds the identical call for the rest of the turn', async () => {
    mockSend
      .mockResolvedValueOnce(
        turn('', [
          { id: 'c1', name: 'erase_file', args: { id: 1 } },
          { id: 'c2', name: 'erase_file', args: { id: 1 } },
        ]),
      )
      .mockResolvedValueOnce(turn('باشد'));
    const authorize = vi.fn(async () => false);
    const executeTool = vi.fn(async () => ({ erased: 1 }));
    await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'auto',
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('caps the number of tool calls in one turn', async () => {
    mockSend
      .mockResolvedValueOnce(
        turn('', [
          { id: 'c1', name: 'search_files', args: { query: 'a' } },
          { id: 'c2', name: 'search_files', args: { query: 'b' } },
          { id: 'c3', name: 'search_files', args: { query: 'c' } },
        ]),
      )
      .mockResolvedValueOnce(turn('تمام'));
    const executeTool = vi.fn(async () => ({ count: 0 }));
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool,
      authorize: vi.fn(async () => true),
      maxToolCallsPerTurn: 2,
    });
    expect(executeTool).toHaveBeenCalledTimes(2);
    const capped = result.appended.find((m) => (m.content ?? '').includes('tool-call limit reached'));
    expect(capped).toBeTruthy();
  });

  it('re-checks the tier before each call, so a mid-turn change re-arms egress confirmation', async () => {
    mockSend
      .mockResolvedValueOnce(
        turn('', [
          { id: 'c1', name: 'read_file_text', args: { id: 1 } },
          { id: 'c2', name: 'read_file_text', args: { id: 2 } },
        ]),
      )
      .mockResolvedValueOnce(turn('خواندم'));
    let tier: 'full' | 'auto' = 'full';
    const authorize = vi.fn(async () => true);
    const executeTool = vi.fn(async (_call: ToolCall) => {
      tier = 'auto';
      return { text: 'متن' };
    });
    await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      getTier: () => tier,
      executeTool,
      authorize,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(executeTool).toHaveBeenCalledTimes(2);
  });

  it('stop during a pending confirmation settles the run without executing, even if answered later', async () => {
    mockSend.mockResolvedValueOnce(
      turn('', [{ id: 'c1', name: 'erase_file', args: { id: 1 } }]),
    );
    const controller = new AbortController();
    let answer: (allowed: boolean) => void = () => undefined;
    const authorize = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    const executeTool = vi.fn(async () => ({ erased: 1 }));
    const pending = runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'auto',
      signal: controller.signal,
      executeTool,
      authorize,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(authorize).toHaveBeenCalledTimes(1);
    controller.abort();
    const result = await pending;
    answer(true);
    expect(result.stopReason).toBe('cancelled');
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('passes the run signal to executeTool', async () => {
    const controller = new AbortController();
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'search_files', args: {} }]))
      .mockResolvedValueOnce(turn('تمام'));
    const executeTool = vi.fn(async (_call: ToolCall, _signal?: AbortSignal) => ({ count: 0 }));
    await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      signal: controller.signal,
      executeTool,
      authorize: vi.fn(async () => true),
    });
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(executeTool.mock.calls[0]?.[1]).toBe(controller.signal);
  });

  it('executor errors become tool results, not crashes', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'get_file', args: { id: 99 } }]))
      .mockResolvedValueOnce(turn('پیدا نشد'));
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => {
        throw new Error('no library file with id 99');
      }),
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain('no library file with id 99');
  });

  it('read_file_content carries bytes transiently and stores only the summary + reference', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'read_file_content', args: { id: 7 } }]))
      .mockResolvedValueOnce(turn('خواندم'));
    const result = await runAgentTurn([userMsg], {
      provider: 'google',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => ({
        filePart: { fileId: 7, name: 'x.pdf', mimeType: 'application/pdf', dataBase64: 'QUJD' },
        id: 7,
        sentToModel: true,
      })),
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content).not.toContain('QUJD');
    expect(toolMsg?.content).toContain('sentToModel');
    expect(toolMsg?.fileRefId).toBe(7);
    expect(toolMsg?.filePart?.dataBase64).toBe('QUJD');
  });

  it('abort settles pending calls with cancelled results', async () => {
    mockSend.mockResolvedValueOnce(
      turn('', [{ id: 'c1', name: 'search_files', args: {} }]),
    );
    const controller = new AbortController();
    const executeTool = vi.fn(async () => {
      controller.abort();
      return { count: 0 };
    });
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      signal: controller.signal,
      executeTool,
      authorize: vi.fn(async () => true),
    });
    expect(result.stopReason).toBe('cancelled');
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('abort during a tool run settles every pending call exactly once', async () => {
    mockSend.mockResolvedValueOnce(
      turn('', [
        { id: 'c1', name: 'search_files', args: {} },
        { id: 'c2', name: 'get_file', args: { id: 1 } },
      ]),
    );
    const controller = new AbortController();
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const executeTool = vi.fn(
      (_call: ToolCall, signal?: AbortSignal) =>
        new Promise<unknown>((_resolve, reject) => {
          markStarted();
          signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );
    const run = runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      signal: controller.signal,
      executeTool,
      authorize: vi.fn(async () => true),
    });
    await started;
    controller.abort();
    const result = await run;

    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(result.stopReason).toBe('cancelled');
    const toolMsgs = result.appended.filter((m) => m.role === 'tool');
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual(['c1', 'c2']);
    for (const toolMsg of toolMsgs) {
      expect(toolMsg.content).toContain('cancelled by user');
    }
  });

  it('a result arriving after abort is recorded as cancelled, not success', async () => {
    mockSend.mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'search_files', args: {} }]));
    const controller = new AbortController();
    const executeTool = vi.fn(async () => {
      controller.abort();
      return { count: 5 };
    });
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      signal: controller.signal,
      executeTool,
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toBe('{"error":"cancelled by user"}');
    expect(result.stopReason).toBe('cancelled');
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('a signal aborted before the run stops without a model turn', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      signal: controller.signal,
      executeTool: vi.fn(async () => ({})),
      authorize: vi.fn(async () => true),
    });
    expect(result.stopReason).toBe('cancelled');
    expect(result.appended).toEqual([]);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('caps an oversized text result in stored content', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'read_file_text', args: { id: 1 } }]))
      .mockResolvedValueOnce(turn('خواندم'));
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => ({ text: 'x'.repeat(200_000) })),
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain('کوتاه شد');
    expect(toolMsg?.content?.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
    const parsed = JSON.parse(toolMsg?.content ?? '{}') as { truncated?: boolean; preview?: string };
    expect(parsed.truncated).toBe(true);
    expect(parsed.preview).toContain('{"text":"xxxx');
  });

  it('caps a wide oversized result without copying it whole', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'list_tasks', args: {} }]))
      .mockResolvedValueOnce(turn('تمام'));
    const items = Array.from({ length: 5_000 }, (_, i) => ({ id: i, text: 'y'.repeat(100) }));
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => ({ items })),
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content?.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
    expect(toolMsg?.content).toContain('کوتاه شد');
    expect(() => JSON.parse(toolMsg?.content ?? '')).not.toThrow();
  });

  it('keeps file bytes out of stored content and the event summary of an oversized result', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'read_file_content', args: { id: 7 } }]))
      .mockResolvedValueOnce(turn('خواندم'));
    const events: AgentEvent[] = [];
    const dataBase64 = 'Q'.repeat(100_000);
    const result = await runAgentTurn([userMsg], {
      provider: 'google',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => ({
        filePart: { fileId: 7, name: 'x.pdf', mimeType: 'application/pdf', dataBase64 },
        id: 7,
        note: 'z'.repeat(100_000),
      })),
      authorize: vi.fn(async () => true),
      onEvent: (event) => events.push(event),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content?.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
    expect(toolMsg?.content).not.toContain('Q'.repeat(1_000));
    // The bytes stay available transiently for the live request.
    expect(toolMsg?.filePart?.dataBase64).toBe(dataBase64);
    expect(toolMsg?.fileRefId).toBe(7);
    const done = events.find((e) => e.type === 'tool-done');
    if (done?.type === 'tool-done') {
      expect(done.summary.length).toBeLessThanOrEqual(161);
      expect(done.summary).not.toContain('QQQQ');
    } else {
      throw new Error('expected a tool-done event');
    }
  });

  it('falls back to an error result for an unserializable circular result', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'search_files', args: {} }]))
      .mockResolvedValueOnce(turn('تمام'));
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => circular),
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain('قابل خواندن نبود');
    expect(result.stopReason).toBe('done');
  });

  it('treats a non-Error abort reason as cancellation', async () => {
    mockSend.mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'search_files', args: {} }]));
    const controller = new AbortController();
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      signal: controller.signal,
      executeTool: vi.fn(async () => {
        controller.abort();
        throw { name: 'AbortError' };
      }),
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toBe('{"error":"cancelled by user"}');
    expect(result.stopReason).toBe('cancelled');
  });

  it('ignores a malformed filePart instead of storing it as raw bytes', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'search_files', args: {} }]))
      .mockResolvedValueOnce(turn('تمام'));
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => ({ filePart: 'junk', value: 1 })),
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.filePart).toBeUndefined();
    expect(toolMsg?.fileRefId).toBeUndefined();
    expect(toolMsg?.content).toBe('{"value":1}');
  });

  it('caps an oversized executor error message as valid JSON', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'get_file', args: { id: 1 } }]))
      .mockResolvedValueOnce(turn('تمام'));
    const result = await runAgentTurn([userMsg], {
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => {
        throw new Error('y'.repeat(100_000));
      }),
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.content?.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
    const parsed = JSON.parse(toolMsg?.content ?? '{}') as { truncated?: boolean };
    expect(parsed.truncated).toBe(true);
  });

  it('leaves a replayable history when a provider turn fails', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'search_files', args: {} }]))
      .mockRejectedValueOnce(new Error('network down'));
    const appended: AiChatMessage[] = [];
    await expect(
      runAgentTurn([userMsg], {
        provider: 'openrouter',
        model: 'm',
        apiKey: 'k',
        tier: 'full',
        executeTool: vi.fn(async () => ({ ok: true })),
        authorize: vi.fn(async () => true),
        onAppend: (msg) => appended.push(msg),
      }),
    ).rejects.toThrow('network down');
    const calls = appended
      .filter((m) => m.role === 'assistant' && m.toolCalls)
      .flatMap((m) => (m.toolCalls ?? []).map((c) => c.id));
    const answered = appended.filter((m) => m.role === 'tool').map((m) => m.toolCallId);
    expect(calls).toEqual(['c1']);
    expect(answered).toEqual(['c1']);
  });

  it('stamps the provider and model on persisted file parts', async () => {
    mockSend
      .mockResolvedValueOnce(turn('', [{ id: 'c1', name: 'read_file_content', args: { id: 1 } }]))
      .mockResolvedValueOnce(turn('done'));
    const result = await runAgentTurn([userMsg], {
      provider: 'google',
      model: 'gemini-test',
      apiKey: 'k',
      tier: 'full',
      executeTool: vi.fn(async () => ({
        filePart: { fileId: 1, name: 'a.pdf', mimeType: 'application/pdf', dataBase64: 'AA==' },
      })),
      authorize: vi.fn(async () => true),
    });
    const toolMsg = result.appended.find((m) => m.role === 'tool');
    expect(toolMsg?.filePartProvider).toBe('google');
    expect(toolMsg?.filePartModel).toBe('gemini-test');
  });
});

describe('tool result capping helpers', () => {
  it('capResultText leaves short text unchanged and marks the cut', () => {
    expect(capResultText('کوتاه')).toBe('کوتاه');
    const capped = capResultText('a'.repeat(MAX_TOOL_RESULT_CHARS + 10));
    expect(capped.startsWith('a'.repeat(1_000))).toBe(true);
    expect(capped.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
    expect(capped).toContain('کوتاه شد');
  });

  it('stringifyToolResultCapped matches JSON for ordinary results', () => {
    const value = { count: 2, nested: { ok: true, list: [1, 'دو', null] } };
    expect(stringifyToolResultCapped(value, 10_000)).toBe(JSON.stringify(value));
    expect(stringifyToolResultCapped(undefined, 10_000)).toBe('null');
    expect(stringifyToolResultCapped({ when: new Date('2026-01-01T00:00:00.000Z') }, 10_000)).toBe(
      '{"when":"2026-01-01T00:00:00.000Z"}',
    );
  });

  it('stringifyToolResultCapped stays within budget for huge strings, arrays and objects', () => {
    const hugeString = stringifyToolResultCapped({ text: 'x'.repeat(500_000) }, 1_000);
    expect(hugeString.length).toBeLessThanOrEqual(1_000);
    const hugeArray = stringifyToolResultCapped(
      Array.from({ length: 100_000 }, (_, i) => i),
      1_000,
    );
    expect(hugeArray.length).toBeLessThanOrEqual(1_000);
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 10_000; i += 1) wide[`k${i}`] = 'v'.repeat(50);
    expect(stringifyToolResultCapped(wide, 1_000).length).toBeLessThanOrEqual(1_000);
  });

  it('stringifyToolResultCapped rejects circular structures and bigint like JSON.stringify', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => stringifyToolResultCapped(circular, 1_000)).toThrow(TypeError);
    expect(() => stringifyToolResultCapped({ n: 10n }, 1_000)).toThrow(TypeError);
  });
});
