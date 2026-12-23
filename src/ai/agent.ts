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
import { settleDanglingToolCalls } from './chatStore';
import {
  egressKindForTool,
  needsConfirmationForCall,
  TOOL_MAP,
  type EgressConfirmationState,
  type ToolEgressKind,
} from './tools';
import type { AiAccessTier, AiChatMessage, AiProviderId, ResolvedFilePart, ToolCall } from './types';
import { newAiId } from './types';

export const MAX_TOOL_ROUNDS = 12;
/** Tool calls attempted in one user turn (executed, denied or capped). */
export const MAX_TOOL_CALLS_PER_TURN = 24;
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
  /**
   * Fresh tier lookup consulted before every tool call, so a tier
   * change mid-run applies to the next confirmation decision instead
   * of only taking effect on the next user turn. Falls back to
   * `tier` when absent or throwing.
   */
  getTier?: () => AiAccessTier;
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
  maxToolCallsPerTurn?: number;
}

export interface AgentRunResult {
  /** New messages appended to history during this turn (assistant/tool). */
  appended: AiChatMessage[];
  stopReason: 'done' | 'max-rounds' | 'cancelled';
}

const TOOL_RESULT_TRUNCATED = '\n…[نتیجهٔ ابزار کوتاه شد]';

/** Cap stored tool-result text, marking the cut when one happened. */
export function capResultText(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  const keep = Math.max(0, MAX_TOOL_RESULT_CHARS - TOOL_RESULT_TRUNCATED.length);
  return `${text.slice(0, keep)}${TOOL_RESULT_TRUNCATED}`;
}

interface CappedText {
  text: string;
  truncated: boolean;
}

/**
 * JSON text for a tool result built under a hard character budget.
 * Serialization stops adding output once the budget is spent (and
 * long strings are sliced before being escaped), so a huge result
 * is never copied whole just to be cut down afterwards. Values
 * JSON cannot represent (circular structures, bigint, throwing
 * accessors) throw, matching `JSON.stringify` failure.
 */
function stringifyCapped(value: unknown, maxChars: number): CappedText {
  const budget =
    Number.isFinite(maxChars) && maxChars > 0 ? Math.trunc(maxChars) : MAX_TOOL_RESULT_CHARS;
  const parts: string[] = [];
  let size = 0;
  let truncated = false;
  const ancestors = new Set<object>();

  const push = (chunk: string): void => {
    if (truncated || chunk.length === 0) return;
    const room = budget - size;
    if (room <= 0) {
      truncated = true;
      return;
    }
    if (chunk.length <= room) {
      parts.push(chunk);
      size += chunk.length;
      return;
    }
    parts.push(chunk.slice(0, room));
    size = budget;
    truncated = true;
  };

  const write = (current: unknown, key: string): void => {
    if (truncated) return;
    if (current === null) {
      push('null');
      return;
    }
    const kind = typeof current;
    if (kind === 'string') {
      const room = Math.max(0, budget - size);
      push(JSON.stringify((current as string).slice(0, room)));
      return;
    }
    if (kind === 'number') {
      push(Number.isFinite(current as number) ? String(current) : 'null');
      return;
    }
    if (kind === 'boolean') {
      push(current ? 'true' : 'false');
      return;
    }
    if (kind === 'undefined' || kind === 'function' || kind === 'symbol') {
      push('null');
      return;
    }
    if (kind === 'bigint') throw new TypeError('bigint cannot be serialized');
    const obj = current as Record<string, unknown>;
    if (ancestors.has(obj)) throw new TypeError('circular structure cannot be serialized');
    const toJSON = obj.toJSON;
    if (typeof toJSON === 'function') {
      ancestors.add(obj);
      let converted: unknown;
      try {
        converted = (toJSON as (k: string) => unknown).call(obj, key);
      } finally {
        ancestors.delete(obj);
      }
      if (converted !== obj) {
        write(converted, key);
        return;
      }
    }
    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        push('[');
        for (let i = 0; i < obj.length; i += 1) {
          if (truncated) break;
          if (i > 0) push(',');
          write(obj[i], String(i));
        }
        push(']');
      } else {
        push('{');
        let first = true;
        for (const k of Object.keys(obj)) {
          if (truncated) break;
          const child = obj[k];
          if (child === undefined || typeof child === 'function' || typeof child === 'symbol') {
            continue;
          }
          if (!first) push(',');
          first = false;
          const room = Math.max(0, budget - size);
          push(JSON.stringify(k.slice(0, room)));
          push(':');
          write(child, k);
        }
        push('}');
      }
    } finally {
      ancestors.delete(obj);
    }
  };

  write(value, '');
  return { text: parts.join(''), truncated };
}

/** Bounded JSON text for a tool result (see `stringifyCapped`). */
export function stringifyToolResultCapped(value: unknown, maxChars: number): string {
  return stringifyCapped(value, maxChars).text;
}

/**
 * Stored content for an oversized result: a valid JSON envelope
 * carrying the bounded preview. A cut mid-structure would leave
 * invalid JSON behind, and escaping can expand the preview, so the
 * preview shrinks until the envelope itself fits the cap.
 */
function truncatedToolContent(preview: string): string {
  let text = preview;
  for (;;) {
    const candidate = JSON.stringify({
      truncated: true,
      preview: text,
      note: 'نتیجهٔ ابزار کوتاه شد',
    });
    if (candidate.length <= MAX_TOOL_RESULT_CHARS || text.length === 0) return candidate;
    const scaled = Math.floor(text.length * (MAX_TOOL_RESULT_CHARS / candidate.length));
    text = text.slice(0, Math.max(0, scaled - 1));
  }
}

function asFilePart(value: unknown): AiChatMessage['filePart'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const fp = value as Record<string, unknown>;
  if (typeof fp.fileId !== 'number' || !Number.isFinite(fp.fileId)) return undefined;
  if (typeof fp.name !== 'string' || typeof fp.mimeType !== 'string' || typeof fp.dataBase64 !== 'string') {
    return undefined;
  }
  return {
    fileId: Math.trunc(fp.fileId),
    name: fp.name,
    mimeType: fp.mimeType,
    dataBase64: fp.dataBase64,
  };
}

function splitFilePart(result: unknown): { stored: unknown; filePart?: AiChatMessage['filePart'] } {
  if (!result || typeof result !== 'object' || !('filePart' in result)) return { stored: result };
  const { filePart: rawPart, ...rest } = result as Record<string, unknown>;
  const filePart = asFilePart(rawPart);
  return filePart ? { stored: rest, filePart } : { stored: rest };
}

function resultSummary(result: unknown): string {
  try {
    // The summary never includes raw file bytes: a `filePart` can be
    // megabytes of base64 that would otherwise be copied whole just
    // to keep the first 160 characters.
    const { stored } = splitFilePart(result);
    const capped = stringifyCapped(stored, 160);
    return capped.truncated ? `${capped.text}…` : capped.text;
  } catch {
    return '';
  }
}

function toolMessage(
  call: ToolCall,
  result: unknown,
  provider: AiProviderId,
  model: string,
): AiChatMessage {
  // read_file_content returns {filePart, ...summary}: the raw bytes
  // ride along transiently for the live request; the stored content
  // is only the small summary plus a persisted file reference.
  const { stored, filePart } = splitFilePart(result);
  let content: string;
  try {
    const capped = stringifyCapped(stored, MAX_TOOL_RESULT_CHARS);
    content = capped.truncated ? truncatedToolContent(capped.text) : capped.text;
  } catch {
    content = JSON.stringify({ error: 'نتیجهٔ ابزار قابل خواندن نبود.' });
  }
  return {
    id: newAiId('msg'),
    role: 'tool',
    toolCallId: call.id,
    name: call.name,
    content,
    ...(filePart
      ? {
          filePart,
          fileRefId: filePart.fileId,
          filePartProvider: provider,
          filePartModel: model,
        }
      : {}),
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
  if (e instanceof Error) return e.name === 'AbortError';
  // Abort reasons raised by fetch surfaces are DOMExceptions, which
  // are not Error instances in every runtime.
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'AbortError'
  );
}

function errorText(e: unknown): string {
  try {
    return e instanceof Error ? e.message : String(e);
  } catch {
    return 'unknown error';
  }
}

/** Whether a tool result is an error result (`{error: …}`). */
function resultHasError(result: unknown): boolean {
  return (
    result !== null &&
    typeof result === 'object' &&
    'error' in (result as Record<string, unknown>)
  );
}

/** Stable key for one denied call: tool name plus canonical arguments. */
function deniedCallKey(call: ToolCall): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(value as Record<string, unknown>).sort()) {
        out[key] = canonical((value as Record<string, unknown>)[key]);
      }
      return out;
    }
    return value;
  };
  let argsText: string;
  try {
    argsText = JSON.stringify(canonical(call.args ?? {})) ?? '{}';
  } catch {
    argsText = '{}';
  }
  return `${call.name}\n${argsText}`;
}

const DENIED_RESULT = {
  error: 'denied by the user',
  note: 'The user declined this action in the app. Do not retry it; explain and offer an alternative.',
};

/**
 * Run one user turn to completion. `history` must already end with the
 * user message; returned `appended` messages are persisted by the caller,
 * and `onAppend` reports each message as it is produced. Any assistant
 * toolCalls turn left without results is closed out before the run ends
 * or a provider error propagates, so stored history stays replayable.
 */
export async function runAgentTurn(
  history: readonly AiChatMessage[],
  deps: AgentDeps,
): Promise<AgentRunResult> {
  const messages: AiChatMessage[] = settleDanglingToolCalls([
    { id: '', title: '', createdAt: 0, updatedAt: 0, tier: null, messages: [...history] },
  ])[0].messages;
  const appended: AiChatMessage[] = [];
  const maxRounds = deps.maxRounds ?? MAX_TOOL_ROUNDS;
  const maxToolCalls =
    typeof deps.maxToolCallsPerTurn === 'number' &&
    Number.isFinite(deps.maxToolCallsPerTurn) &&
    deps.maxToolCallsPerTurn > 0
      ? Math.trunc(deps.maxToolCallsPerTurn)
      : MAX_TOOL_CALLS_PER_TURN;
  // Per-turn confirmation state: nothing from earlier turns unlocks
  // egress in this turn, and only a successful egress read unlocks
  // its kind for the rest of this turn.
  const egressState: EgressConfirmationState = { metadata: false, task: false, content: false };
  const deniedCallKeys = new Set<string>();
  const deniedEgressKinds = new Set<ToolEgressKind>();
  let toolCallsThisTurn = 0;
  let lastTier: AiAccessTier | null = null;
  const resolveTier = (): AiAccessTier => {
    let tier: AiAccessTier;
    try {
      tier = deps.getTier?.() ?? deps.tier;
    } catch {
      tier = deps.tier;
    }
    // A tier change mid-turn re-arms the egress confirmations: a read
    // that needed no prompt under the previous tier does not unlock
    // later egress under the new one. Denials stay binding regardless.
    if (lastTier !== null && tier !== lastTier) {
      egressState.metadata = false;
      egressState.task = false;
      egressState.content = false;
    }
    lastTier = tier;
    return tier;
  };
  /**
   * Await an authorization answer, settled at once by a run cancel.
   * The caller records a cancellation (not a binding denial) when the
   * signal fired, so a late answer after Stop cannot start the tool.
   */
  const awaitAuthorize = async (call: ToolCall): Promise<boolean> => {
    const signal = deps.signal;
    if (!signal) return deps.authorize(call).catch(() => false);
    if (signal.aborted) return false;
    let resolveAbort: (allowed: boolean) => void = () => undefined;
    const abortRace = new Promise<boolean>((resolve) => {
      resolveAbort = resolve;
    });
    const onAbort = (): void => resolveAbort(false);
    let listening = false;
    try {
      signal.addEventListener?.('abort', onAbort, { once: true });
      listening = true;
    } catch {
      listening = false;
    }
    try {
      return await Promise.race([
        deps.authorize(call).catch(() => false),
        abortRace,
      ]);
    } finally {
      if (listening) {
        try {
          signal.removeEventListener?.('abort', onAbort);
        } catch {
          // Listener cleanup is best effort.
        }
      }
    }
  };
  // Resolved file bytes are cached for this run so repeated rounds do
  // not re-read and re-encode the same stored file from disk; the
  // provider still receives the attachment on each stateless request.
  const filePartCache = new Map<number, ResolvedFilePart | null>();
  const resolveFilePart = deps.resolveFilePart
    ? async (fileId: number): Promise<ResolvedFilePart | null> => {
        if (filePartCache.has(fileId)) return filePartCache.get(fileId) ?? null;
        let resolved: ResolvedFilePart | null = null;
        try {
          resolved = (await deps.resolveFilePart?.(fileId)) ?? null;
        } catch {
          resolved = null;
        }
        filePartCache.set(fileId, resolved);
        return resolved;
      }
    : undefined;
  const push = (msg: AiChatMessage): void => {
    messages.push(msg);
    appended.push(msg);
    deps.onAppend?.(msg);
  };

  const toolMsg = (call: ToolCall, result: unknown): AiChatMessage =>
    toolMessage(call, result, deps.provider, deps.model);

  const settlePending = (reason: string): void => {
    // Close every assistant toolCalls turn that lacks results (stop or
    // error mid-round) so the stored history is always replayable.
    for (const msg of [...appended]) {
      if (msg.role !== 'assistant' || !msg.toolCalls?.length) continue;
      for (const call of msg.toolCalls) {
        const answered = appended.some((m) => m.role === 'tool' && m.toolCallId === call.id);
        if (!answered) push(toolMsg(call, { error: reason }));
      }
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
        resolveFilePart,
        filePartCache,
      });
    } catch (e) {
      if (isAbort(e) || deps.signal?.aborted) {
        settlePending('cancelled by user');
        return { appended, stopReason: 'cancelled' };
      }
      settlePending('provider error');
      throw e;
    }
    push(assistantMessage(turn));
    if (turn.toolCalls.length === 0) {
      return { appended, stopReason: 'done' };
    }
    for (const call of turn.toolCalls) {
      toolCallsThisTurn += 1;
      if (deps.signal?.aborted) {
        push(toolMsg(call, { error: 'cancelled by user' }));
        deps.onEvent?.({ type: 'tool-denied', call });
        continue;
      }
      if (toolCallsThisTurn > maxToolCalls) {
        const result = {
          error: 'tool-call limit reached for this turn',
          note: 'Do not call more tools in this turn; answer from the results already gathered.',
        };
        push(toolMsg(call, result));
        deps.onEvent?.({ type: 'tool-denied', call });
        continue;
      }
      const def = TOOL_MAP.get(call.name);
      if (!def) {
        const result = { error: `unknown tool: ${call.name}` };
        push(toolMsg(call, result));
        deps.onEvent?.({ type: 'tool-done', call, ok: false, summary: resultSummary(result) });
        continue;
      }
      const egressKind = egressKindForTool(call.name);
      const callKey = deniedCallKey(call);
      if (deniedCallKeys.has(callKey) || (egressKind !== null && deniedEgressKinds.has(egressKind))) {
        // A denial binds for the rest of the turn: the identical call,
        // and any other egress read of a denied kind, is refused
        // without asking again and without executing.
        push(toolMsg(call, DENIED_RESULT));
        deps.onEvent?.({ type: 'tool-denied', call });
        continue;
      }
      if (needsConfirmationForCall(resolveTier(), call, egressState)) {
        const allowed = await awaitAuthorize(call);
        if (deps.signal?.aborted) {
          push(toolMsg(call, { error: 'cancelled by user' }));
          deps.onEvent?.({ type: 'tool-denied', call });
          continue;
        }
        if (!allowed) {
          deniedCallKeys.add(callKey);
          if (egressKind !== null) deniedEgressKinds.add(egressKind);
          push(toolMsg(call, DENIED_RESULT));
          deps.onEvent?.({ type: 'tool-denied', call });
          continue;
        }
      }
      deps.onEvent?.({ type: 'tool-start', call });
      try {
        const result = await deps.executeTool(call, deps.signal);
        if (deps.signal?.aborted) {
          // The run was cancelled while the tool ran (its executor
          // may not honor the signal); record the cancellation
          // rather than a success the user asked to stop.
          push(toolMsg(call, { error: 'cancelled by user' }));
          deps.onEvent?.({ type: 'tool-denied', call });
          continue;
        }
        if (egressKind !== null && !resultHasError(result)) {
          egressState[egressKind] = true;
        }
        push(toolMsg(call, result));
        deps.onEvent?.({ type: 'tool-done', call, ok: !resultHasError(result), summary: resultSummary(result) });
      } catch (e) {
        if (isAbort(e) || deps.signal?.aborted) {
          push(toolMsg(call, { error: 'cancelled by user' }));
          deps.onEvent?.({ type: 'tool-denied', call });
          continue;
        }
        const result = { error: errorText(e) };
        push(toolMsg(call, result));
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
        resolveFilePart,
        filePartCache,
      });
      push(assistantMessage({ ...turn, toolCalls: [] }));
    } catch (e) {
      if (!isAbort(e) && !deps.signal?.aborted) throw e;
      settlePending('cancelled by user');
      return { appended, stopReason: 'cancelled' };
    }
  }
  if (deps.signal?.aborted) {
    settlePending('cancelled by user');
    return { appended, stopReason: 'cancelled' };
  }
  return { appended, stopReason: 'max-rounds' };
}
