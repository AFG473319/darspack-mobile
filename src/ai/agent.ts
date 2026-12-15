/**
 * Agent loop (حلقهٔ دستیار): one user message → repeated model turns
 * and tool executions until the model answers in text, the round cap
 * is hit, or the user stops it. Provider I/O, tool execution and the
 * confirmation UI are injected, so the loop itself is pure logic and
 * unit-testable with fakes.
 *
 * Invariants the providers rely on:
 * - Every assistant toolCalls turn is followed by exactly one tool
 *   result per call before the next model turn — including denials,
 *   errors and cancellation, which become {error: …} results.
 * - Tool results stored in history are capped so one huge file read
 *   cannot blow up every later request.
 */
import { sendAiTurn, type ProviderTurnResult } from './providers';
import { isContentEgressTool, needsConfirmationForCall, TOOL_MAP } from './tools';
import type { AiAccessTier, AiChatMessage, AiProviderId, ResolvedFilePart, ToolCall } from './types';
import { newAiId } from './types';

export const MAX_TOOL_ROUNDS = 12;
/** Chars of a single tool result kept in history/sent to the model. */
export const MAX_TOOL_RESULT_CHARS = 40000;

export type AgentEvent =
  | { type: 'tool-start'; call: ToolCall }
  | { type: 'tool-done'; call: ToolCall; ok: boolean; summary: string }
  | { type: 'tool-denied'; call: ToolCall };

export interface AgentDeps {
  provider: AiProviderId;
  model: string;
  apiKey: string;
  tier: AiAccessTier;
  signal?: AbortSignal;
  /** Receives the run signal so long-running tool work can stop on cancel. */
  executeTool: (call: ToolCall, signal?: AbortSignal) => Promise<unknown>;
  /** Re-resolve raw file bytes for read_file_content replays (later turns). */
  resolveFilePart?: (fileId: number) => Promise<ResolvedFilePart | null>;
  /** Ask the user to approve one tool call (confirm card in chat). */
  authorize: (call: ToolCall) => Promise<boolean>;
  onTextDelta?: (delta: string) => void;
  onEvent?: (event: AgentEvent) => void;
  /** Called as each message is appended, so the caller can persist incrementally. */
  onAppend?: (msg: AiChatMessage) => void;
  maxRounds?: number;
}

export interface AgentRunResult {
  /** New messages appended to history during this turn (assistant/tool). */
  appended: AiChatMessage[];
  stopReason: 'done' | 'max-rounds' | 'cancelled';
}

function capResultText(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n…[نتیجهٔ ابزار کوتاه شد]`;
}

function resultSummary(result: unknown): string {
  try {
    const text = JSON.stringify(result) ?? '';
    return text.length > 160 ? `${text.slice(0, 160)}…` : text;
  } catch {
    return '';
  }
}

function toolMessage(call: ToolCall, result: unknown): AiChatMessage {
  // read_file_content returns {filePart, ...summary}: the raw bytes
  // ride along transiently for the live request; the stored content
  // is only the small summary plus a persisted file reference.
  let filePart: AiChatMessage['filePart'];
  let stored: unknown = result;
  if (result && typeof result === 'object' && 'filePart' in (result as Record<string, unknown>)) {
    const { filePart: fp, ...rest } = result as Record<string, unknown> & { filePart: AiChatMessage['filePart'] };
    filePart = fp;
    stored = rest;
  }
  let content: string;
  try {
    content = JSON.stringify(stored) ?? 'null';
  } catch {
    content = JSON.stringify({ error: 'نتیجهٔ ابزار قابل خواندن نبود.' });
  }
  return {
    id: newAiId('msg'),
    role: 'tool',
    toolCallId: call.id,
    name: call.name,
    content: capResultText(content),
    ...(filePart ? { filePart, fileRefId: filePart.fileId } : {}),
    ts: Date.now(),
  };
}

function assistantMessage(turn: ProviderTurnResult): AiChatMessage {
  return {
    id: newAiId('msg'),
    role: 'assistant',
    content: turn.text,
    ...(turn.toolCalls.length > 0 ? { toolCalls: turn.toolCalls } : {}),
    ...(turn.geminiParts ? { geminiParts: turn.geminiParts } : {}),
    ts: Date.now(),
  };
}

function isAbort(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

/**
 * Run one user turn to completion. `history` must already end with the
 * user message; returned `appended` messages are persisted by the caller.
 * Provider errors propagate to the caller (history keeps whatever tool
 * results were already appended by the caller via onAppend? — no: the
 * caller persists only on success, so a provider failure mid-turn loses
 * that turn’s tool results but keeps the user message; the next send
 * replays cleanly because no dangling tool calls remain).
 */
export async function runAgentTurn(
  history: readonly AiChatMessage[],
  deps: AgentDeps,
): Promise<AgentRunResult> {
  const messages: AiChatMessage[] = [...history];
  const appended: AiChatMessage[] = [];
  const maxRounds = deps.maxRounds ?? MAX_TOOL_ROUNDS;
  let hasContentEgress = history.some(
    (m) => m.role === 'tool' && m.name !== undefined && isContentEgressTool(m.name),
  );
  const push = (msg: AiChatMessage): void => {
    messages.push(msg);
    appended.push(msg);
    if (msg.role === 'tool' && msg.name !== undefined && isContentEgressTool(msg.name)) {
      hasContentEgress = true;
    }
    deps.onAppend?.(msg);
  };

  const settlePending = (reason: string): void => {
    // Close any assistant toolCalls turn that lacks results (stop/error
    // mid-round) so the stored history is always replayable.
    for (let i = appended.length - 1; i >= 0; i -= 1) {
      const msg = appended[i];
      if (msg.role !== 'assistant' || !msg.toolCalls?.length) continue;
      for (const call of msg.toolCalls) {
        const answered = appended.some((m) => m.role === 'tool' && m.toolCallId === call.id);
        if (!answered) push(toolMessage(call, { error: reason }));
      }
      return;
    }
  };

  for (let round = 0; round < maxRounds; round += 1) {
    if (deps.signal?.aborted) {
      settlePending('cancelled by user');
      return { appended, stopReason: 'cancelled' };
    }
    let turn: ProviderTurnResult;
    try {
      turn = await sendAiTurn(deps.provider, {
        model: deps.model,
        apiKey: deps.apiKey,
        messages,
        toolsEnabled: true,
        signal: deps.signal,
        onTextDelta: deps.onTextDelta,
        resolveFilePart: deps.resolveFilePart,
      });
    } catch (e) {
      if (isAbort(e)) {
        settlePending('cancelled by user');
        return { appended, stopReason: 'cancelled' };
      }
      throw e;
    }
    push(assistantMessage(turn));
    if (turn.toolCalls.length === 0) {
      return { appended, stopReason: 'done' };
    }
    for (const call of turn.toolCalls) {
      if (deps.signal?.aborted) {
        push(toolMessage(call, { error: 'cancelled by user' }));
        deps.onEvent?.({ type: 'tool-denied', call });
        continue;
      }
      const def = TOOL_MAP.get(call.name);
      if (!def) {
        const result = { error: `unknown tool: ${call.name}` };
        push(toolMessage(call, result));
        deps.onEvent?.({ type: 'tool-done', call, ok: false, summary: resultSummary(result) });
        continue;
      }
      if (needsConfirmationForCall(deps.tier, call, hasContentEgress)) {
        const allowed = await deps.authorize(call).catch(() => false);
        if (deps.signal?.aborted) {
          push(toolMessage(call, { error: 'cancelled by user' }));
          deps.onEvent?.({ type: 'tool-denied', call });
          continue;
        }
        if (!allowed) {
          const result = { error: 'denied by the user', note: 'The user declined this action in the app. Do not retry it; explain and offer an alternative.' };
          push(toolMessage(call, result));
          deps.onEvent?.({ type: 'tool-denied', call });
          continue;
        }
      }
      deps.onEvent?.({ type: 'tool-start', call });
      try {
        const result = await deps.executeTool(call, deps.signal);
        push(toolMessage(call, result));
        deps.onEvent?.({ type: 'tool-done', call, ok: !(result && typeof result === 'object' && 'error' in (result as Record<string, unknown>)), summary: resultSummary(result) });
      } catch (e) {
        if (isAbort(e)) {
          push(toolMessage(call, { error: 'cancelled by user' }));
          deps.onEvent?.({ type: 'tool-denied', call });
          continue;
        }
        const result = { error: e instanceof Error ? e.message : String(e) };
        push(toolMessage(call, result));
        deps.onEvent?.({ type: 'tool-done', call, ok: false, summary: resultSummary(result) });
      }
    }
  }

  // Round cap: one final text-only turn so the user gets an answer.
  if (!deps.signal?.aborted) {
    try {
      const turn = await sendAiTurn(deps.provider, {
        model: deps.model,
        apiKey: deps.apiKey,
        messages: [
          ...messages,
          {
            id: newAiId('msg'),
            role: 'user',
            content: 'توقف: سقف تعداد گام‌های ابزار پر شده است. از نتایج موجود یک پاسخ نهایی کوتاه بده و بگو ادامه‌اش را در پیام بعدی بگوید.',
            ts: Date.now(),
          },
        ],
        toolsEnabled: false,
        signal: deps.signal,
        onTextDelta: deps.onTextDelta,
        resolveFilePart: deps.resolveFilePart,
      });
      push(assistantMessage({ ...turn, toolCalls: [] }));
    } catch (e) {
      if (!isAbort(e)) throw e;
      settlePending('cancelled by user');
      return { appended, stopReason: 'cancelled' };
    }
  }
  return { appended, stopReason: 'max-rounds' };
}
