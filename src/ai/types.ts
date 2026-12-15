/**
 * Shared types for the in-app AI assistant (دستیار هوشمند).
 *
 * The assistant talks to two provider families — OpenRouter
 * (OpenAI-compatible chat completions) and Google AI Studio (Gemini
 * generateContent) — behind one tool-calling loop. Internal messages
 * are provider-neutral; each provider module converts to and from its
 * wire format. `geminiParts` keeps the raw Gemini content parts of a
 * model turn so thought signatures survive a replay (Gemini requires
 * the parts back verbatim in multi-turn function calling).
 */

export type AiProviderId = 'openrouter' | 'google';

/**
 * How much the user is asked before a tool runs:
 * - strict: every mutating/outward/access tool is confirmed in chat
 *   (pure reads always run, so the model can gather context).
 * - auto: the model decides when it is unsure (its system prompt tells
 *   it to ask instead of acting), with a hard floor — destructive,
 *   outward and access tools always confirm.
 * - full: nothing confirms. OS-level consent (the system folder
 *   picker, the share sheet, the sync PIN sheet) still happens; those
 *   are platform surfaces, not app prompts.
 */
export type AiAccessTier = 'strict' | 'auto' | 'full';

export const AI_ACCESS_TIERS: readonly AiAccessTier[] = ['strict', 'auto', 'full'];

/** One model-requested tool invocation. */
export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/**
 * A raw file handed to the model as a native content part
 * (read_file_content). `dataBase64` is transient — it lives only in
 * the running loop's in-memory messages, never in persisted chat
 * JSON; `fileRefId` is the persisted reference used to re-resolve
 * the bytes from the library copy on later turns.
 */
export interface ToolFilePart {
  fileId: number;
  name: string;
  mimeType: string;
  dataBase64: string;
}

/** Resolved file bytes for provider replay (see ToolFilePart). */
export interface ResolvedFilePart {
  name: string;
  mimeType: string;
  dataBase64: string;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content?: string;
  toolCalls?: ToolCall[];
  /** tool_call_id this result answers (role 'tool'). */
  toolCallId?: string;
  /** Tool name for role 'tool' (needed by Gemini functionResponse). */
  name?: string;
  /** Raw Gemini content parts of a model turn, replayed verbatim. */
  geminiParts?: unknown;
  /** Persisted reference to a file sent via read_file_content. */
  fileRefId?: number;
  /** Transient raw bytes for the live run only (stripped before save). */
  filePart?: ToolFilePart;
  ts: number;
}

export interface AiChat {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Per-chat tier override; null = the global default tier. */
  tier: AiAccessTier | null;
  messages: AiChatMessage[];
}

/** Non-secret AI preferences (keys live in the secure store). */
export interface AiSettings {
  provider: AiProviderId;
  openrouterModel: string | null;
  googleModel: string | null;
  defaultTier: AiAccessTier;
  /** Provider for the dedicated title-generation model. */
  titleProvider: AiProviderId;
  /** Title model id; null = derive titles from the first message. */
  titleModel: string | null;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'openrouter',
  openrouterModel: null,
  googleModel: null,
  defaultTier: 'strict',
  titleProvider: 'openrouter',
  titleModel: null,
};

/** A model offered by a provider's model-list endpoint. */
export interface AiModelOption {
  id: string;
  label: string;
  detail?: string;
}

let idCounter = 0;

/** Locally unique id for chats/messages/tool calls (no crypto needed). */
export function newAiId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}
