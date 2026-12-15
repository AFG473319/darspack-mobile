import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockSend = vi.hoisted(() => vi.fn());

vi.mock('./providers', () => ({ sendAiTurn: mockSend }));

import { runAgentTurn } from './agent';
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

  it('auto tier does not ask again when history already had a content read', async () => {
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
    expect(authorize).not.toHaveBeenCalled();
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
});
