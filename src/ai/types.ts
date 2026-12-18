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
 * - strict: every mutating/outward/access tool confirms, and every
 *   egress read confirms too — library metadata, planner tasks and
 *   file contents are all sent to the provider, so none of them run
 *   silently.
 * - auto: destructive, outward and access tools always confirm, as
 *   do bulk/clearing writes and the first successful egress read of
 *   each kind (metadata, tasks, file content) in a turn.
 * - full: nothing confirms. OS-level consent (the system folder
 *   picker, the share sheet, the sync PIN sheet) still happens; those
 *   are platform surfaces, not app prompts. Full carries an
 *   injection-risk label in tier metadata because a crafted file name
 *   or file content can steer the model into acting without a prompt.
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
  /** Provider that originally received this file part, when known. */
  filePartProvider?: AiProviderId;
  /** Model that originally received this file part, when known. */
  filePartModel?: string;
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

const BIDI_AND_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const BIDI_AND_CONTROL_KEEP_LINES_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/**
 * Remove C0/C1 control characters and Unicode bidi controls (marks,
 * embeddings, overrides, isolates, BOM) from text that will be stored
 * or displayed. Joiners (ZWNJ/ZWJ) are kept: Persian spelling needs
 * them. With `keepLineBreaks`, newlines and tabs survive (CR/CRLF are
 * normalized to LF first) for multi-line notes.
 */
export function stripBidiAndControlChars(text: string, keepLineBreaks = false): string {
  if (typeof text !== 'string') return '';
  if (keepLineBreaks) {
    return text.replace(/\r\n?/g, '\n').replace(BIDI_AND_CONTROL_KEEP_LINES_RE, '');
  }
  return text.replace(BIDI_AND_CONTROL_RE, '');
}

/** First `maxChars` Unicode code points of `text` (no split surrogates). */
export function capCodePoints(text: string, maxChars: number): string {
  if (typeof text !== 'string') return '';
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.trunc(maxChars) : 0;
  if (limit === 0) return '';
  const chars = Array.from(text);
  return chars.length > limit ? chars.slice(0, limit).join('') : text;
}

/**
 * Clean one machine-written single-line field for storage/display:
 * bidi/control characters removed, whitespace runs collapsed to one
 * space, trimmed, and capped to a code-point budget.
 */
export function cleanSingleLineField(text: string, maxChars: number): string {
  const stripped = stripBidiAndControlChars(typeof text === 'string' ? text : '');
  const collapsed = stripped.replace(/\s+/g, ' ').trim();
  return capCodePoints(collapsed, maxChars);
}

/**
 * Clean a machine-written multi-line field (a note): bidi/control
 * characters removed except line breaks and tabs, then capped.
 */
export function cleanMultiLineField(text: string, maxChars: number): string {
  const stripped = stripBidiAndControlChars(typeof text === 'string' ? text : '', true);
  return capCodePoints(stripped, maxChars);
}

let idCounter = 0;

/** Locally unique id for chats/messages/tool calls (no crypto needed). */
export function newAiId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}
