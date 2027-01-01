/**
 * Chat persistence (ذخیرهٔ گفتگوها) — AsyncStorage.
 *
 * Each chat is stored under its own key and a small index holds the
 * chat ids with their updatedAt values, so saving or deleting one
 * chat never rewrites the others. Data written by the previous
 * single-blob format (`darspack.aiChats.v1`) is migrated on load;
 * the legacy key is removed only after the per-chat copy is stored.
 * Malformed entries are skipped, and a detailed load reports whether
 * the store was fresh, loaded cleanly, loaded with skipped corrupt
 * entries, or could not be read at all. Saves, deletes, and bulk
 * rewrites run through a serialized write queue, so concurrent
 * callers cannot interleave their index updates.
 *
 * Transient file bytes never persist (only fileRefId references do).
 * API keys never touch this store (they live in the secure store),
 * and sync PINs are never written anywhere.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { quarantineText } from '../core/storageQuarantine';
import {
  AI_ACCESS_TIERS,
  cleanSingleLineField,
  type AiAccessTier,
  type AiChat,
  type AiChatMessage,
} from './types';

const LEGACY_CHATS_KEY = 'darspack.aiChats.v1';
const CHATS_INDEX_KEY = 'darspack.aiChats.index.v2';
const CHAT_KEY_PREFIX = 'darspack.aiChat.v2.';
const CORRUPT_CHATS_KEY = 'darspack.aiChats.corrupt.v2';
const CHAT_FORMAT_VERSION = 2;
export const MAX_MESSAGES_PER_CHAT = 400;
/** Refuse to write a single chat value larger than the Android CursorWindow budget. */
export const MAX_CHAT_SAVE_CHARS = 1_000_000;
const CHAT_REPAIRED_KEY = 'darspack.aiChats.repaired.v2';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function chatKey(id: string): string {
  return `${CHAT_KEY_PREFIX}${encodeURIComponent(id)}`;
}

function chatIdFromKey(key: string): string | null {
  if (!key.startsWith(CHAT_KEY_PREFIX)) return null;
  const encoded = key.slice(CHAT_KEY_PREFIX.length);
  if (!encoded) return null;
  try {
    const id = decodeURIComponent(encoded);
    return id || null;
  } catch {
    return encoded;
  }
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
  if (raw.filePartProvider === 'openrouter' || raw.filePartProvider === 'google') {
    msg.filePartProvider = raw.filePartProvider;
  }
  if (typeof raw.filePartModel === 'string' && raw.filePartModel) {
    msg.filePartModel = raw.filePartModel.slice(0, 300);
  }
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
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : null;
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
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : createdAt,
    tier,
    messages: trimMessagesToTurnBoundary(messages, MAX_MESSAGES_PER_CHAT),
  };
}

function parseLegacyChatsDetailed(
  text: string,
): { chats: AiChat[]; skipped: number } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !Array.isArray(raw.chats)) return null;
  const seen = new Set<string>();
  const chats: AiChat[] = [];
  let skipped = 0;
  for (const entry of raw.chats) {
    const chat = coerceChat(entry);
    if (!chat) {
      skipped += 1;
      continue;
    }
    if (seen.has(chat.id)) continue;
    seen.add(chat.id);
    chats.push(chat);
  }
  return { chats: chats.sort((a, b) => b.updatedAt - a.updatedAt), skipped };
}

export function parseAiChats(text: string | null | undefined): AiChat[] {
  if (!text) return [];
  return parseLegacyChatsDetailed(text)?.chats ?? [];
}

interface ChatIndexEntry {
  id: string;
  updatedAt: number;
}

function serializeIndex(entries: readonly ChatIndexEntry[]): string {
  return JSON.stringify({ version: CHAT_FORMAT_VERSION, entries });
}

function indexEntriesFor(chats: readonly AiChat[]): ChatIndexEntry[] {
  return chats.map((chat) => ({ id: chat.id, updatedAt: chat.updatedAt }));
}

/**
 * Parse the index value. Returns null when the value cannot be read
 * as an index at all; malformed individual entries are skipped and
 * reported through `corrupt` while the healthy ids are kept.
 */
function parseChatIndex(
  text: string,
): { entries: ChatIndexEntry[]; corrupt: boolean } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  let list: unknown[];
  if (Array.isArray(raw.entries)) {
    list = raw.entries;
  } else if (Array.isArray(raw.ids)) {
    list = raw.ids;
  } else {
    return null;
  }
  const seen = new Set<string>();
  const entries: ChatIndexEntry[] = [];
  let corrupt = false;
  for (const entry of list) {
    let id: string | null = null;
    let updatedAt = 0;
    if (typeof entry === 'string') {
      id = entry || null;
    } else if (isRecord(entry)) {
      const rawId = entry.id;
      if (typeof rawId === 'string' && rawId) {
        id = rawId;
        const rawUpdatedAt = entry.updatedAt;
        updatedAt =
          typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) ? rawUpdatedAt : 0;
      }
    }
    if (!id) {
      corrupt = true;
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, updatedAt });
  }
  return { entries, corrupt };
}

function parseStoredChat(text: string | null, expectedId: string): AiChat | null {
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const chat = coerceChat(raw);
  if (!chat || chat.id !== expectedId) return null;
  return chat;
}

function cleanChatForSave(chat: AiChat): AiChat | null {
  if (!isRecord(chat)) return null;
  const id = strOrNull(chat.id);
  const createdAt =
    typeof chat.createdAt === 'number' && Number.isFinite(chat.createdAt) ? chat.createdAt : null;
  if (!id || createdAt === null) return null;
  const messages = Array.isArray(chat.messages) ? chat.messages : [];
  return {
    ...chat,
    id,
    createdAt,
    updatedAt:
      typeof chat.updatedAt === 'number' && Number.isFinite(chat.updatedAt)
        ? chat.updatedAt
        : createdAt,
    // Transient file bytes never persist; only fileRefId references do.
    messages: trimMessagesToTurnBoundary(messages, MAX_MESSAGES_PER_CHAT).map((msg) => {
      if (!msg.filePart) return msg;
      const { filePart: _dropped, ...rest } = msg;
      return rest;
    }),
  };
}

function cleanChatsForSave(chats: readonly AiChat[]): AiChat[] {
  const seen = new Set<string>();
  const clean: AiChat[] = [];
  for (const chat of chats) {
    const cleaned = cleanChatForSave(chat);
    if (!cleaned || seen.has(cleaned.id)) continue;
    seen.add(cleaned.id);
    clean.push(cleaned);
  }
  return clean.sort((a, b) => b.updatedAt - a.updatedAt);
}

async function writeFullSet(chats: readonly AiChat[]): Promise<boolean> {
  try {
    const pairs: Array<[string, string]> = chats.map(
      (chat) => [chatKey(chat.id), JSON.stringify(chat)] as [string, string],
    );
    pairs.push([CHATS_INDEX_KEY, serializeIndex(indexEntriesFor(chats))]);
    await AsyncStorage.multiSet(pairs);
    return true;
  } catch {
    return false;
  }
}

async function writeIndexForChats(chats: readonly AiChat[]): Promise<boolean> {
  try {
    await AsyncStorage.setItem(CHATS_INDEX_KEY, serializeIndex(indexEntriesFor(chats)));
    return true;
  } catch {
    return false;
  }
}

async function removeKeyBestEffort(key: string): Promise<boolean> {
  try {
    await AsyncStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** Preserve an unreadable raw value in quarantine, archiving any earlier copy. */
async function quarantineRaw(raw: string): Promise<boolean> {
  return (await quarantineText(raw, CORRUPT_CHATS_KEY)) !== 'failed';
}

/**
 * Snapshot a stored chat's raw pre-repair form under a unique key
 * before a settled (rewritten) version overwrites it. Returns false
 * when the snapshot could not be stored.
 */
export async function preserveRawChatSnapshot(chat: AiChat): Promise<boolean> {
  let raw: string;
  try {
    raw = JSON.stringify(chat);
  } catch {
    return false;
  }
  try {
    await AsyncStorage.setItem(`${CHAT_REPAIRED_KEY}.${Date.now().toString(36)}.${Math.floor(Math.random() * 1e6).toString(36)}`, raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * Serialized write queue: every mutating operation (single-chat saves
 * and deletes, bulk rewrites, and the rewrites a load performs while
 * migrating or rebuilding the index) runs one at a time, in call
 * order, so concurrent callers cannot interleave their index
 * read-modify-write cycles and clobber each other's entries.
 */
let writeQueue: Promise<void> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(
    () => task(),
    () => task(),
  );
  writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function scanChatIdsFromKeys(): Promise<string[]> {
  const keys = await AsyncStorage.getAllKeys();
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const key of keys) {
    const id = chatIdFromKey(key);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/**
 * Index entries for a single-chat write. A missing or unreadable
 * index is rebuilt from the per-chat keys that are present; null
 * means storage could not be read and the caller must not write.
 */
async function readIndexEntriesForWrite(): Promise<ChatIndexEntry[] | null> {
  let text: string | null;
  try {
    text = await AsyncStorage.getItem(CHATS_INDEX_KEY);
  } catch {
    return null;
  }
  if (text !== null) {
    const parsed = parseChatIndex(text);
    if (parsed) return parsed.entries;
  }
  try {
    const ids = await scanChatIdsFromKeys();
    return ids.map((id) => ({ id, updatedAt: 0 }));
  } catch {
    return null;
  }
}

export type AiChatLoadStatus = 'fresh' | 'ok' | 'corrupt' | 'error';

export interface AiChatLoadResult {
  /**
   * - fresh: nothing is stored yet.
   * - ok: everything stored was read.
   * - corrupt: reads succeeded but some stored data was unreadable
   *   or invalid and was skipped; `chats` holds the healthy set.
   * - error: a storage read failed; `chats` is not authoritative
   *   (it may be empty or partial) and must not be saved back over
   *   the stored data.
   */
  status: AiChatLoadStatus;
  /** Healthy chats, deduped and ordered by updatedAt descending. */
  chats: AiChat[];
  /** True when status is 'corrupt'. */
  corrupt: boolean;
  /** Messages for the failures behind an 'error' status. */
  readErrors: string[];
  /** True when a legacy single-blob store was migrated by this load. */
  migrated: boolean;
  /** True when chats were recovered from per-chat keys outside the index. */
  recovered: boolean;
}

function loadErrorResult(
  chats: AiChat[],
  readErrors: string[],
  corrupt: boolean,
  recovered: boolean,
): AiChatLoadResult {
  return { status: 'error', chats, corrupt, readErrors, migrated: false, recovered };
}

/**
 * Load every chat with a detailed outcome. Legacy single-blob data
 * is merged in and migrated to per-chat keys; per-chat keys that are
 * not referenced by the index (for example from an interrupted save)
 * are recovered, and a missing or unreadable index is rebuilt. A
 * storage read failure is reported as status 'error' — never as an
 * authoritative empty store.
 */
export async function loadAiChatsDetailed(): Promise<AiChatLoadResult> {
  const readErrors: string[] = [];
  let corrupt = false;
  let recovered = false;

  let indexText: string | null;
  try {
    indexText = await AsyncStorage.getItem(CHATS_INDEX_KEY);
  } catch (error) {
    return loadErrorResult([], [errorMessage(error)], false, false);
  }
  let legacyText: string | null;
  try {
    legacyText = await AsyncStorage.getItem(LEGACY_CHATS_KEY);
  } catch (error) {
    return loadErrorResult([], [errorMessage(error)], false, false);
  }

  const byId = new Map<string, AiChat>();
  const mergeChat = (chat: AiChat): void => {
    const existing = byId.get(chat.id);
    if (!existing || chat.updatedAt > existing.updatedAt) byId.set(chat.id, chat);
  };

  let staleIndexIds = 0;
  let preservationFailed = false;
  const loadEntries = async (ids: readonly string[]): Promise<void> => {
    if (ids.length === 0) return;
    let pairs: Awaited<ReturnType<typeof AsyncStorage.multiGet>>;
    try {
      pairs = await AsyncStorage.multiGet(ids.map(chatKey));
    } catch (error) {
      readErrors.push(errorMessage(error));
      return;
    }
    for (let i = 0; i < pairs.length; i += 1) {
      const expectedId = ids[i] ?? chatIdFromKey(pairs[i]?.[0] ?? '');
      const rawText = pairs[i]?.[1] ?? null;
      if (!expectedId) {
        corrupt = true;
        continue;
      }
      if (rawText === null) {
        // A missing per-chat key for an index entry is a stale index
        // reference (for example after an interrupted delete), not a
        // corrupt chat. Drop it from the rebuilt index instead of
        // reporting permanent corruption.
        staleIndexIds += 1;
        continue;
      }
      const chat = parseStoredChat(rawText, expectedId);
      if (!chat) {
        corrupt = true;
        if (!(await quarantineRaw(rawText))) preservationFailed = true;
        continue;
      }
      let rawMessages: unknown;
      try {
        rawMessages = (JSON.parse(rawText) as { messages?: unknown }).messages;
      } catch {
        rawMessages = null;
      }
      if (Array.isArray(rawMessages) && rawMessages.length !== chat.messages.length) {
        // History was trimmed or malformed messages were skipped on
        // parse; keep the untouched original before any rewrite saves
        // the shorter form over this key.
        try {
          if ((await quarantineText(rawText, CHAT_REPAIRED_KEY)) === 'failed') {
            preservationFailed = true;
          }
        } catch {
          preservationFailed = true;
        }
      }
      mergeChat(chat);
    }
  };

  let indexInvalid = false;
  let indexEntries: ChatIndexEntry[] | null = null;
  if (indexText !== null) {
    const parsedIndex = parseChatIndex(indexText);
    if (!parsedIndex) {
      indexInvalid = true;
      corrupt = true;
      if (!(await quarantineRaw(indexText))) preservationFailed = true;
    } else {
      indexEntries = parsedIndex.entries;
      if (parsedIndex.corrupt) corrupt = true;
      await loadEntries(indexEntries.map((entry) => entry.id));
    }
  }

  // Per-chat keys outside the index are recovered rather than lost:
  // they are the only source when the index is missing or unreadable,
  // and leftovers from an interrupted single-chat save otherwise.
  let orphanIds: string[] = [];
  if (readErrors.length === 0) {
    try {
      const scannedIds = await scanChatIdsFromKeys();
      const referenced = new Set((indexEntries ?? []).map((entry) => entry.id));
      orphanIds = scannedIds.filter((id) => !referenced.has(id));
      if (orphanIds.length > 0) {
        recovered = true;
        await loadEntries(orphanIds);
      }
    } catch (error) {
      readErrors.push(errorMessage(error));
    }
  }

  let legacyReadable = false;
  if (legacyText !== null) {
    const parsedLegacy = parseLegacyChatsDetailed(legacyText);
    if (!parsedLegacy) {
      corrupt = true;
      // Keep the raw blob recoverable, then drop the unreadable key
      // so later loads do not report the same data again.
      if (await quarantineRaw(legacyText)) {
        await removeKeyBestEffort(LEGACY_CHATS_KEY);
      }
    } else {
      legacyReadable = true;
      if (parsedLegacy.skipped > 0) corrupt = true;
      for (const chat of parsedLegacy.chats) mergeChat(chat);
    }
  }

  const chats = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);

  if (readErrors.length > 0 || preservationFailed) {
    if (preservationFailed) {
      readErrors.push('unreadable chat data could not be preserved before recovery');
    }
    return loadErrorResult(chats, readErrors, corrupt, recovered);
  }

  let migrated = false;
  const needsFullRewrite =
    legacyReadable || indexInvalid || (indexText === null && orphanIds.length > 0);
  if (needsFullRewrite) {
    let rewrote = false;
    try {
      rewrote = await enqueueWrite(async () => {
        if (!(await writeFullSet(chats))) return false;
        if (legacyReadable) await removeKeyBestEffort(LEGACY_CHATS_KEY);
        return true;
      });
    } catch {
      rewrote = false;
    }
    if (rewrote && legacyReadable) migrated = true;
  } else if (orphanIds.length > 0 || staleIndexIds > 0) {
    try {
      await enqueueWrite(() => writeIndexForChats(chats));
    } catch {
      // Index repair is best-effort; the next load retries it.
    }
  }

  const hasStoredData = indexText !== null || legacyText !== null || orphanIds.length > 0;
  const status: AiChatLoadStatus = !hasStoredData ? 'fresh' : corrupt ? 'corrupt' : 'ok';
  return { status, chats, corrupt, readErrors: [], migrated, recovered };
}

/**
 * Compatibility wrapper returning just the chats. Prefer
 * loadAiChatsDetailed, which distinguishes a fresh store and
 * corruption from a storage read failure.
 */
export async function loadAiChats(): Promise<AiChat[]> {
  return (await loadAiChatsDetailed()).chats;
}

/**
 * Save a full chat set (bulk write and migration). Writes one entry
 * per chat plus the index, removes per-chat keys for chats that are
 * no longer in the set, and drops the legacy single-blob key.
 * Returns false instead of throwing when storage fails.
 */
async function saveAiChatsNow(chats: readonly AiChat[]): Promise<boolean> {
  const clean = cleanChatsForSave(chats);
  const cleanIds = new Set(clean.map((chat) => chat.id));
  let existingIds: string[];
  try {
    existingIds = await scanChatIdsFromKeys();
  } catch {
    return false;
  }
  if (!(await writeFullSet(clean))) return false;
  try {
    const staleKeys = existingIds.filter((id) => !cleanIds.has(id)).map(chatKey);
    if (staleKeys.length > 0) await AsyncStorage.multiRemove(staleKeys);
    await AsyncStorage.removeItem(LEGACY_CHATS_KEY);
  } catch {
    // The new set is stored; stale keys are retried by the next save.
    return false;
  }
  return true;
}

/** Bulk-save queued behind any other pending writes. See `saveAiChatsNow`. */
export async function saveAiChats(chats: readonly AiChat[]): Promise<boolean> {
  try {
    return await enqueueWrite(() => saveAiChatsNow(chats));
  } catch {
    return false;
  }
}

/**
 * Save a single chat without rewriting the others: writes its entry,
 * then the index entry for it. Returns false instead of throwing
 * when storage fails; see loadAiChatsDetailed for recovery of a
 * chat whose index update did not complete.
 */
async function saveAiChatNow(chat: AiChat): Promise<boolean> {
  const clean = cleanChatForSave(chat);
  if (!clean) return false;
  const serialized = JSON.stringify(clean);
  if (serialized.length > MAX_CHAT_SAVE_CHARS) return false;
  const entries = await readIndexEntriesForWrite();
  if (!entries) return false;
  try {
    await AsyncStorage.setItem(chatKey(clean.id), serialized);
  } catch {
    return false;
  }
  const nextEntries = [
    { id: clean.id, updatedAt: clean.updatedAt },
    ...entries.filter((entry) => entry.id !== clean.id),
  ].sort((a, b) => b.updatedAt - a.updatedAt);
  try {
    await AsyncStorage.setItem(CHATS_INDEX_KEY, serializeIndex(nextEntries));
  } catch {
    return false;
  }
  return true;
}

/** Single-chat save queued behind any other pending writes. See `saveAiChatNow`. */
export async function saveAiChat(chat: AiChat): Promise<boolean> {
  try {
    return await enqueueWrite(() => saveAiChatNow(chat));
  } catch {
    return false;
  }
}

/**
 * Delete a single chat: removes its entry, then its index entry.
 * Returns false instead of throwing when storage fails.
 */
async function deleteAiChatNow(id: string): Promise<boolean> {
  if (typeof id !== 'string' || !id) return false;
  const entries = await readIndexEntriesForWrite();
  if (!entries) return false;
  try {
    await AsyncStorage.removeItem(chatKey(id));
  } catch {
    return false;
  }
  const nextEntries = entries.filter((entry) => entry.id !== id);
  try {
    await AsyncStorage.setItem(CHATS_INDEX_KEY, serializeIndex(nextEntries));
  } catch {
    return false;
  }
  return true;
}

/** Single-chat delete queued behind any other pending writes. See `deleteAiChatNow`. */
export async function deleteAiChat(id: string): Promise<boolean> {
  if (typeof id !== 'string' || !id) return false;
  try {
    return await enqueueWrite(() => deleteAiChatNow(id));
  } catch {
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
    // Each assistant turn is followed by exactly one result per unique
    // call id: the stored result when present, a synthetic interruption
    // result otherwise. Unclaimed, duplicate or id-less tool messages
    // are dropped because providers reject them.
    const toolById = new Map<string, AiChatMessage>();
    for (const msg of chat.messages) {
      if (msg.role === 'tool' && msg.toolCallId && !toolById.has(msg.toolCallId)) {
        toolById.set(msg.toolCallId, msg);
      }
    }
    const messages: AiChatMessage[] = [];
    for (const msg of chat.messages) {
      if (msg.role === 'tool') continue;
      messages.push(msg);
      if (msg.role === 'assistant' && msg.toolCalls?.length) {
        const seen = new Set<string>();
        for (const call of msg.toolCalls) {
          if (seen.has(call.id)) continue;
          seen.add(call.id);
          const existing = toolById.get(call.id);
          if (existing) {
            messages.push(existing);
          } else {
            messages.push({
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
    }
    const same =
      messages.length === chat.messages.length &&
      messages.every((msg, index) => msg === chat.messages[index]);
    if (same) return chat;
    changed = true;
    return { ...chat, messages };
  });
  return changed ? settled : (chats as AiChat[]);
}

/** First user message, trimmed to a title-sized snippet (Persian-safe). */
export function autoTitle(firstUserText: string): string {
  const lines = firstUserText
    .split(/\r?\n/)
    .map((l) => cleanSingleLineField(l, 49))
    .filter(Boolean);
  const cleaned = lines[0] ?? '';
  const chars = Array.from(cleaned);
  if (chars.length === 0) return 'گفتگوی تازه';
  return chars.length > 48 ? `${chars.slice(0, 48).join('')}…` : cleaned;
}

export { AI_ACCESS_TIERS };
