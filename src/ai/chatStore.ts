/**
 * Chat persistence (ذخیرهٔ گفتگوها) — AsyncStorage, tolerant like the
 * catalog store: malformed entries are skipped, storage failures
 * read as "no chats" and failed saves are dropped. API keys never
 * touch this store (they live in the secure store), and sync PINs are
 * never written anywhere.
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
    externalDirUri: typeof raw.externalDirUri === 'string' ? raw.externalDirUri : null,
    messages: messages.slice(-MAX_MESSAGES_PER_CHAT),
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

export async function saveAiChats(chats: readonly AiChat[]): Promise<void> {
  try {
    await AsyncStorage.setItem(CHATS_KEY, JSON.stringify({ chats }));
  } catch {
    // Best-effort: the in-memory list stays authoritative for the session.
  }
}

/** First user message, trimmed to a title-sized snippet (Persian-safe). */
export function autoTitle(firstUserText: string): string {
  const lines = firstUserText.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const first = lines[0] ?? 'گفتگوی تازه';
  const chars = Array.from(first);
  return chars.length > 48 ? `${chars.slice(0, 48).join('')}…` : first;
}

export { AI_ACCESS_TIERS };
