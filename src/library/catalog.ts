/**
 * On-device catalog (فهرست) — pure parse/serialize for the metadata store.
 *
 * The catalog is one JSON document: every file record (active and
 * trashed) plus the next id to allocate. Parsing is tolerant like the
 * rest of the app: malformed entries are skipped, never fatal, and
 * `nextId` is pushed past every existing id so a damaged counter can
 * never make a new import overwrite a stored file.
 */
import { resolveKind, type LibraryFile } from '../core/types';
import { recordNameFrom, recoveredOriginalName, sanitizeFileName } from './filenames';

export interface Catalog {
  files: LibraryFile[];
  nextId: number;
}

export const EMPTY_CATALOG: Catalog = { files: [], nextId: 1 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIntOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function hasControlChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * A stored name is a single file name inside the library folder, so it
 * must never carry a path separator, be a dot segment, or contain
 * control characters. Unsafe values are dropped; callers fall back to
 * a generated `<id>-file` name.
 */
function usableStoredName(value: unknown): string | null {
  const storedName = toStringOrNull(value);
  if (!storedName) return null;
  if (storedName.includes('/') || storedName.includes('\\')) return null;
  const trimmed = storedName.trim();
  if (trimmed === '.' || trimmed === '..') return null;
  if (hasControlChar(storedName)) return null;
  return storedName;
}

function coerceFile(raw: unknown): LibraryFile | null {
  if (!isRecord(raw)) return null;
  const id = toIntOrNull(raw.id);
  const name = toStringOrNull(raw.name);
  if (id === null || id < 1 || name === null || !name) return null;
  const file: LibraryFile = {
    id,
    name,
    subject: toStringOrNull(raw.subject),
    chapter: toIntOrNull(raw.chapter),
    lesson: toIntOrNull(raw.lesson),
    kind: typeof raw.kind === 'string' ? resolveKind(raw.kind) : null,
    size: toIntOrNull(raw.size) ?? 0,
    available: raw.available !== false,
  };
  const storedName = usableStoredName(raw.storedName);
  if (storedName) file.storedName = storedName;
  const originalName = toStringOrNull(raw.originalName);
  // Records saved before `originalName` existed get it backfilled:
  // recovered from the stored name when possible, else the display
  // name — so every loaded record carries an original name.
  file.originalName = originalName
    ? recordNameFrom(originalName)
    : recoveredOriginalName(id, storedName, name);
  const hash = toStringOrNull(raw.hash);
  if (hash) file.hash = hash;
  const schoolYear = raw.schoolYear;
  if (typeof schoolYear === 'string' || schoolYear === null) file.schoolYear = schoolYear;
  const note = toStringOrNull(raw.note);
  if (note) file.note = note;
  if (Array.isArray(raw.tags)) {
    file.tags = raw.tags.filter((t): t is string => typeof t === 'string' && t.length > 0);
  }
  const importedAt = toStringOrNull(raw.importedAt);
  if (importedAt) file.importedAt = importedAt;
  const deletedAt = toStringOrNull(raw.deletedAt);
  if (deletedAt) file.deletedAt = deletedAt;
  return file;
}

/**
 * Replacement stored name for a record whose stored name duplicates an
 * earlier record's: `<id>-<sanitized original>`, with a numeric suffix
 * appended when even that name is already taken.
 */
function regeneratedStoredName(file: LibraryFile, taken: ReadonlySet<string>): string {
  const base = `${file.id}-${sanitizeFileName(file.originalName || 'file')}`;
  let candidate = base;
  for (let suffix = 2; taken.has(candidate); suffix += 1) {
    candidate = `${base}-${suffix}`;
  }
  return candidate;
}

export function serializeCatalog(catalog: Catalog): string {
  return JSON.stringify(catalog);
}

export function parseCatalogDetailed(text: string | null | undefined): {
  catalog: Catalog;
  corrupt: boolean;
} {
  const empty: Catalog = { files: [], nextId: 1 };
  if (!text) return { catalog: empty, corrupt: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { catalog: empty, corrupt: true };
  }
  if (!isRecord(raw) || !Array.isArray(raw.files)) return { catalog: empty, corrupt: true };

  const seen = new Set<number>();
  const seenStoredNames = new Set<string>();
  const files: LibraryFile[] = [];
  let maxId = 0;
  for (const entry of raw.files) {
    const file = coerceFile(entry);
    if (!file || seen.has(file.id)) continue;
    seen.add(file.id);
    if (file.storedName) {
      if (seenStoredNames.has(file.storedName)) {
        file.storedName = regeneratedStoredName(file, seenStoredNames);
      }
      seenStoredNames.add(file.storedName);
    }
    files.push(file);
    if (file.id > maxId) maxId = file.id;
  }
  const storedNext = toIntOrNull(raw.nextId) ?? 1;
  return {
    catalog: { files, nextId: Math.max(storedNext, maxId + 1, 1) },
    corrupt: false,
  };
}

export function parseCatalog(text: string | null | undefined): Catalog {
  return parseCatalogDetailed(text).catalog;
}
