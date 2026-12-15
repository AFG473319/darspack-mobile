/**
 * Chat persistence (ذخیرهٔ گفتگوها) — AsyncStorage, tolerant like the
 * catalog store: malformed entries are skipped, storage failures
 * read as "no chats" and saves report failure by returning false.
 * API keys never touch this store (they live in the secure store),
 * and sync PINs are never written anywhere.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AI_ACCESS_TIERS, type AiAccessTier, type AiChat, type AiChatMessage } from './types';

const CHATS_KEY = 'darspack.aiChats.v1';
const MAX_MESSAGES_PER_CHAT = 400;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function coerceMessage(raw: unknown): AiChatMessage | null {
  if (!isRecord(raw)) return null;
  const role = raw.role;
  if (role !== 'user' && role !== 'assistant' && role !== 'tool') return null;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
  if (!id) return null;
  const msg: AiChatMessage = {
    id,
    role,
    ts: typeof raw.ts === 'number' && Number.isFinite(raw.ts) ? raw.ts : 0,
  };
  if (typeof raw.content === 'string') msg.content = raw.content;
  if (typeof raw.fileRefId === 'number' && Number.isFinite(raw.fileRefId)) msg.fileRefId = raw.fileRefId;
  if (typeof raw.toolCallId === 'string') msg.toolCallId = raw.toolCallId;
  if (typeof raw.name === 'string') msg.name = raw.name;
  if ('geminiParts' in raw) msg.geminiParts = raw.geminiParts;
  if (Array.isArray(raw.toolCalls)) {
    const calls = [];
    for (const entry of raw.toolCalls) {
      if (!isRecord(entry)) continue;
      if (typeof entry.id !== 'string' || typeof entry.name !== 'string' || !entry.name) continue;
      calls.push({
        id: entry.id,
        name: entry.name,
        args: isRecord(entry.args) ? entry.args : {},
      });
    }
    if (calls.length > 0) msg.toolCalls = calls;
  }
  return msg;
}

/**
 * Keep the last `cap` messages without splitting a tool turn: when the
 * cut lands inside a run of tool results, the leading results are
 * orphans (their assistant turn was trimmed away) and are dropped too.
 * A window that starts on an assistant message keeps that message, so
 * its tool results still have their turn.
 */
export function trimMessagesToTurnBoundary(
  messages: readonly AiChatMessage[],
  cap: number,
): AiChatMessage[] {
  const limit = Number.isFinite(cap) ? Math.max(0, Math.trunc(cap)) : messages.length;
  let start = Math.max(0, messages.length - limit);
  // Only a real cut can orphan tool results; an uncut history is kept whole.
  while (start > 0 && start < messages.length && messages[start]?.role === 'tool') start += 1;
  return messages.slice(start);
}

function coerceChat(raw: unknown): AiChat | null {
  if (!isRecord(raw)) return null;
  const id = strOrNull(raw.id);
  const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : null;
  if (!id || createdAt === null) return null;
  const messages = Array.isArray(raw.messages)
    ? raw.messages.map(coerceMessage).filter((m): m is AiChatMessage => m !== null)
    : [];
  const tierRaw = raw.tier;
  const tier: AiAccessTier | null =
    tierRaw === 'strict' || tierRaw === 'auto' || tierRaw === 'full' ? tierRaw : null;
  return {
    id,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'گفتگوی تازه',
    createdAt,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : createdAt,
    tier,
    messages: trimMessagesToTurnBoundary(messages, MAX_MESSAGES_PER_CHAT),
  };
}

export function parseAiChats(text: string | null | undefined): AiChat[] {
  if (!text) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isRecord(raw) || !Array.isArray(raw.chats)) return [];
  const seen = new Set<string>();
  const chats: AiChat[] = [];
  for (const entry of raw.chats) {
    const chat = coerceChat(entry);
    if (!chat || seen.has(chat.id)) continue;
    seen.add(chat.id);
    chats.push(chat);
  }
  return chats.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadAiChats(): Promise<AiChat[]> {
  try {
    return parseAiChats(await AsyncStorage.getItem(CHATS_KEY));
  } catch {
    return [];
  }
}

export async function saveAiChats(chats: readonly AiChat[]): Promise<boolean> {
  try {
    // Transient file bytes never persist; only fileRefId references do.
    const clean = chats.map((chat) => ({
      ...chat,
      messages: chat.messages.map((msg) => {
        if (!msg.filePart) return msg;
        const { filePart: _dropped, ...rest } = msg;
        return rest;
      }),
    }));
    await AsyncStorage.setItem(CHATS_KEY, JSON.stringify({ chats: clean }));
    return true;
  } catch {
    // Best-effort: the in-memory list stays authoritative for the session.
    return false;
  }
}

/**
 * Close out any assistant toolCalls turn that never got its results
 * (app killed mid-run, run stopped while the chat screen was gone).
 * Without this the stored history would be unreplayable: providers
 * require a result for every call. Returns the same array when
 * nothing dangles.
 */
export function settleDanglingToolCalls(chats: readonly AiChat[]): AiChat[] {
  let changed = false;
  const settled = chats.map((chat) => {
    const answered = new Set(
      chat.messages.filter((m) => m.role === 'tool' && m.toolCallId).map((m) => m.toolCallId as string),
    );
    const missing: AiChatMessage[] = [];
    for (const msg of chat.messages) {
      if (msg.role !== 'assistant' || !msg.toolCalls) continue;
      for (const call of msg.toolCalls) {
        if (!answered.has(call.id)) {
          missing.push({
            id: `settled-${call.id}`,
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({ error: 'interrupted: the app was closed before this finished' }),
            ts: msg.ts,
          });
        }
      }
    }
    if (missing.length === 0) return chat;
    changed = true;
    // Re-emit each assistant turn followed by its results in call
    // order: existing results keep their place, synthetics fill the gaps.
    const toolById = new Map<string, AiChatMessage>();
    for (const msg of chat.messages) {
      if (msg.role === 'tool' && msg.toolCallId) toolById.set(msg.toolCallId, msg);
    }
    const syntheticById = new Map(missing.map((m) => [m.toolCallId as string, m]));
    const emitted = new Set<string>();
    const messages: AiChatMessage[] = [];
    for (const msg of chat.messages) {
      if (msg.role === 'tool' && msg.toolCallId && emitted.has(msg.toolCallId)) continue;
      messages.push(msg);
      if (msg.role === 'assistant' && msg.toolCalls) {
        for (const call of msg.toolCalls) {
          if (emitted.has(call.id)) continue;
          emitted.add(call.id);
          const existing = toolById.get(call.id);
          if (existing) messages.push(existing);
          const synthetic = syntheticById.get(call.id);
          if (synthetic) messages.push(synthetic);
        }
      }
    }
    return { ...chat, messages };
  });
  return changed ? settled : (chats as AiChat[]);
}

/** First user message, trimmed to a title-sized snippet (Persian-safe). */
export function autoTitle(firstUserText: string): string {
  const lines = firstUserText.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const first = lines[0] ?? 'گفتگوی تازه';
  const chars = Array.from(first);
  return chars.length > 48 ? `${chars.slice(0, 48).join('')}…` : first;
}

export { AI_ACCESS_TIERS };
