/**
 * On-device catalog (فهرست) — pure parse/serialize for the metadata store.
 *
 * The catalog is one JSON document: every file record (active and
 * trashed) plus the next id to allocate. Parsing is tolerant like the
 * rest of the app: malformed entries are skipped, never fatal, and
 * `nextId` is pushed past every existing id so a damaged counter can
 * never make a new import overwrite a stored file.
 */
import { ALLOWED_KINDS, resolveKind, type LibraryFile } from '../core/types';
import { MAX_FILE_NAME_BYTES, recordNameFrom, recoveredOriginalName, sanitizeFileName, utf8ByteLength } from './filenames';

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
/** Per-field length budgets at coerce time, so one record cannot carry an unbounded payload. */
export const MAX_CATALOG_NAME_CHARS = 1024;
export const MAX_CATALOG_FIELD_CHARS = 256;
export const MAX_CATALOG_NOTE_CHARS = 4096;
export const MAX_CATALOG_HASH_CHARS = 256;
export const MAX_CATALOG_STORED_NAME_CHARS = 1024;
export const MAX_CATALOG_TAGS = 32;
export const MAX_CATALOG_TAG_CHARS = 128;

const KNOWN_FILE_FIELDS = new Set([
  'id',
  'name',
  'subject',
  'chapter',
  'lesson',
  'kind',
  'size',
  'available',
  'storedName',
  'originalName',
  'hash',
  'schoolYear',
  'note',
  'tags',
  'importedAt',
  'deletedAt',
]);

function capString(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function usableStoredName(value: unknown): string | null {
  const storedName = toStringOrNull(value);
  if (!storedName) return null;
  if (storedName.length > MAX_CATALOG_STORED_NAME_CHARS) return null;
  if (storedName.includes('/') || storedName.includes('\\')) return null;
  const trimmed = storedName.trim();
  if (trimmed === '.' || trimmed === '..') return null;
  if (hasControlChar(storedName)) return null;
  return storedName;
}

interface CoercedFile {
  file: LibraryFile | null;
  /** True when the record was dropped from its stored form or coerced (capped, recased, name discarded). */
  coerced: boolean;
}

let coerceRuns = 0;

/** Number of full record coercion passes performed since process start. */
export function getCatalogCoercionStats(): { passes: number } {
  return { passes: coerceRuns };
}

function coerceFile(raw: unknown): CoercedFile {
  coerceRuns += 1;
  if (!isRecord(raw)) return { file: null, coerced: true };
  const id = toIntOrNull(raw.id);
  const name = toStringOrNull(raw.name);
  if (id === null || id < 1 || name === null || !name) return { file: null, coerced: true };
  let coerced = false;
  const cap = (value: string, max: number): string => {
    if (value.length > max) coerced = true;
    return capString(value, max);
  };
  const cappedName = cap(name, MAX_CATALOG_NAME_CHARS);
  const rawSubject = toStringOrNull(raw.subject);
  if (raw.subject !== undefined && raw.subject !== null && rawSubject === null) coerced = true;
  const file: LibraryFile = {
    id,
    name: cappedName,
    subject: rawSubject === null ? null : cap(rawSubject, MAX_CATALOG_FIELD_CHARS),
    chapter: toIntOrNull(raw.chapter),
    lesson: toIntOrNull(raw.lesson),
    kind: typeof raw.kind === 'string' ? resolveKind(raw.kind) : null,
    size: toIntOrNull(raw.size) ?? 0,
    available: raw.available !== false,
  };
  const storedName = usableStoredName(raw.storedName);
  // A present-but-unusable stored name is a repair (the record falls
  // back to a generated name and its real file becomes unreferenced),
  // unlike an absent one on older records, which is normal.
  if (storedName === null && typeof raw.storedName === 'string' && raw.storedName.length > 0) {
    coerced = true;
  }
  if (storedName) file.storedName = storedName;
  const originalName = toStringOrNull(raw.originalName);
  // Records saved before `originalName` existed get it backfilled:
  // recovered from the stored name when possible, else the display
  // name — so every loaded record carries an original name.
  file.originalName = cap(
    originalName ? recordNameFrom(originalName) : recoveredOriginalName(id, storedName, cappedName),
    MAX_CATALOG_NAME_CHARS,
  );
  const hash = toStringOrNull(raw.hash);
  if (hash) {
    // Hash casing is normalized so producers that differ only in
    // case still compare equal.
    const normalized = cap(hash.trim().toLowerCase(), MAX_CATALOG_HASH_CHARS);
    if (normalized !== hash) coerced = true;
    if (normalized) file.hash = normalized;
  }
  const schoolYear = raw.schoolYear;
  if (typeof schoolYear === 'string') file.schoolYear = cap(schoolYear, 64);
  else if (schoolYear === null) file.schoolYear = null;
  const note = toStringOrNull(raw.note);
  if (note) file.note = cap(note, MAX_CATALOG_NOTE_CHARS);
  if (Array.isArray(raw.tags)) {
    const tags: string[] = [];
    for (const tag of raw.tags) {
      if (typeof tag !== 'string' || tag.length === 0) {
        coerced = true;
        continue;
      }
      if (tags.length >= MAX_CATALOG_TAGS) {
        coerced = true;
        continue;
      }
      tags.push(cap(tag, MAX_CATALOG_TAG_CHARS));
    }
    file.tags = tags;
  }
  const importedAt = toStringOrNull(raw.importedAt);
  if (importedAt) file.importedAt = cap(importedAt, 64);
  const deletedAt = toStringOrNull(raw.deletedAt);
  if (deletedAt) file.deletedAt = cap(deletedAt, 64);
  // Unknown fields are preserved verbatim, so an older build saving
  // a newer catalog does not silently strip fields it does not know.
  for (const [key, value] of Object.entries(raw)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (!KNOWN_FILE_FIELDS.has(key)) {
      Object.defineProperty(file, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return { file, coerced };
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
  return JSON.stringify(normalizeCatalog(catalog));
}

export interface ParseCatalogResult {
  catalog: Catalog;
  corrupt: boolean;
  /**
   * True when loaded records had to be repaired to stay addressable,
   * or were dropped or coerced: a malformed entry was dropped, a
   * present-but-unusable stored name was discarded, a field was
   * capped or a hash recased, a duplicate id carrying a different
   * stored file was given a fresh id, or a duplicate stored name
   * was regenerated. Records are kept (never silently dropped with
   * their files) except a repeated entry claiming the same stored
   * copy as an earlier record with that id.
   */
  repaired: boolean;
}

export function parseCatalogDetailed(text: string | null | undefined): ParseCatalogResult {
  const empty: Catalog = { files: [], nextId: 1 };
  if (!text) return { catalog: empty, corrupt: false, repaired: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { catalog: empty, corrupt: true, repaired: false };
  }
  return parseCatalogRaw(raw);
}

/** Parse an already-decoded JSON value as a catalog (see parseCatalogDetailed). */
export function parseCatalogRaw(raw: unknown): ParseCatalogResult {
  const empty: Catalog = { files: [], nextId: 1 };
  if (!isRecord(raw) || !Array.isArray(raw.files)) return { catalog: empty, corrupt: true, repaired: false };

  const coercedFiles: LibraryFile[] = [];
  let maxId = 0;
  let repaired = false;
  for (const entry of raw.files) {
    const { file, coerced } = coerceFile(entry);
    // Dropped and coerced entries count as repairs: their stored
    // files may no longer be referenced by the loaded form.
    if (coerced) repaired = true;
    if (!file) continue;
    coercedFiles.push(file);
    if (file.id > maxId) maxId = file.id;
  }

  // Stored-name repair runs against the full set of names in the
  // catalog (plus names assigned so far), so a regenerated name can
  // never steal a later record's legitimate stored name.
  const allStoredNames = new Set<string>();
  for (const file of coercedFiles) {
    if (file.storedName) allStoredNames.add(file.storedName);
  }

  const byId = new Map<number, LibraryFile>();
  const assignedStoredNames = new Set<string>();
  const files: LibraryFile[] = [];
  let freshId = maxId + 1;
  for (const original of coercedFiles) {
    let file = original;
    const claim = byId.get(file.id);
    if (claim) {
      // A later entry with an already-seen id: when it claims the
      // same stored copy (or no copy) as the record kept for that id,
      // dropping it loses nothing. When it carries a different stored
      // copy, that file exists on disk and must stay reachable, so
      // the record is kept under a fresh id instead of being dropped.
      if (file.storedName === claim.storedName) continue;
      repaired = true;
      file = { ...file, id: freshId };
      freshId += 1;
    }
    const storedName = file.storedName;
    if (storedName) {
      if (assignedStoredNames.has(storedName)) {
        const taken = new Set<string>([...allStoredNames, ...assignedStoredNames]);
        const regenerated = regeneratedStoredName(file, taken);
        file = { ...file, storedName: regenerated, available: false };
        assignedStoredNames.add(regenerated);
        repaired = true;
      } else {
        assignedStoredNames.add(storedName);
      }
    }
    byId.set(file.id, file);
    files.push(file);
  }
  const storedNext = toIntOrNull(raw.nextId) ?? 1;
  return {
    catalog: { files, nextId: Math.max(storedNext, maxId + 1, freshId, 1) },
    corrupt: false,
    repaired,
  };
}

export function parseCatalog(text: string | null | undefined): Catalog {
  return parseCatalogDetailed(text).catalog;
}

/** Smallest safe `nextId` for a file list: one past the largest id. */
export function nextIdFloor(files: readonly LibraryFile[]): number {
  let maxId = 0;
  for (const file of files) {
    if (Number.isFinite(file.id) && file.id > maxId) maxId = Math.trunc(file.id);
  }
  return maxId + 1;
}

function saneNextId(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.trunc(value)) : 1;
}

/**
 * Catalog with `nextId` raised to at least `floor` and past every file
 * id. The counter never moves down, so a snapshot taken before an
 * `await` cannot roll it back when written back later. Returns the
 * input unchanged when it already satisfies the bound.
 */
export function withNextIdAtLeast(catalog: Catalog, floor: number): Catalog {
  const nextId = Math.max(saneNextId(catalog.nextId), saneNextId(floor), nextIdFloor(catalog.files));
  return nextId === catalog.nextId ? catalog : { ...catalog, nextId };
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

function cappedText(value: unknown, max: number): boolean {
  return typeof value === 'string' && value.length <= max;
}

/**
 * True when a record already has the exact shape `coerceFile` would
 * produce, so normalization can keep its object identity instead of
 * rebuilding every record on each catalog commit. Unknown fields are
 * preserved verbatim by coercion, so they need no inspection here.
 */
function isCanonicalFile(entry: unknown): entry is LibraryFile {
  if (!isRecord(entry)) return false;
  if (!isInt(entry.id) || (entry.id as number) < 1) return false;
  if (!cappedText(entry.name, MAX_CATALOG_NAME_CHARS) || !(entry.name as string).length) return false;
  const subject = entry.subject;
  if (subject !== null && !cappedText(subject, MAX_CATALOG_FIELD_CHARS)) return false;
  for (const field of ['chapter', 'lesson']) {
    const value = entry[field];
    if (value !== null && value !== undefined && !isInt(value)) return false;
  }
  const kind = entry.kind;
  if (kind !== null && kind !== undefined && !(ALLOWED_KINDS as readonly string[]).includes(kind as string)) return false;
  if (!isInt(entry.size) || typeof entry.available !== 'boolean') return false;
  if (entry.storedName !== undefined && usableStoredName(entry.storedName) === null) return false;
  const originalName = entry.originalName;
  if (
    typeof originalName !== 'string' ||
    originalName.length > MAX_CATALOG_NAME_CHARS ||
    utf8ByteLength(originalName) > MAX_FILE_NAME_BYTES ||
    recordNameFrom(originalName) !== originalName
  ) {
    return false;
  }
  const hash = entry.hash;
  if (hash !== undefined && hash !== null) {
    if (!cappedText(hash, MAX_CATALOG_HASH_CHARS)) return false;
    if ((hash as string).trim().toLowerCase() !== hash) return false;
  }
  const schoolYear = entry.schoolYear;
  if (schoolYear !== null && schoolYear !== undefined && !cappedText(schoolYear, 64)) return false;
  if (entry.note !== undefined && !cappedText(entry.note, MAX_CATALOG_NOTE_CHARS)) return false;
  if (entry.tags !== undefined) {
    if (!Array.isArray(entry.tags) || entry.tags.length > MAX_CATALOG_TAGS) return false;
    for (const tag of entry.tags) {
      if (!cappedText(tag, MAX_CATALOG_TAG_CHARS) || !(tag as string).length) return false;
    }
  }
  if (entry.importedAt !== undefined && !cappedText(entry.importedAt, 64)) return false;
  if (entry.deletedAt !== undefined && !cappedText(entry.deletedAt, 64)) return false;
  return true;
}

/**
 * Canonical form of a catalog held or persisted in memory: malformed
 * entries dropped, duplicate ids dropped (first wins; a catalog
 * loaded from disk has already been repaired by the parser, so its
 * records are unique here), duplicate stored names regenerated, and
 * `nextId` raised
 * to at least `floor` and past every live id. Serializing runs
 * through this, so a stored catalog can never carry a duplicate id
 * or a counter that would reuse one.
 *
 * Records that are already canonical keep their identity, so a
 * commit that changes one file does not recreate the rest.
 */
export function normalizeCatalog(catalog: Catalog, floor = 1): Catalog {
  const seen = new Set<number>();
  const kept: LibraryFile[] = [];
  let maxId = 0;
  for (const entry of catalog.files) {
    const file = isCanonicalFile(entry) ? entry : coerceFile(entry).file;
    if (!file || seen.has(file.id)) continue;
    seen.add(file.id);
    kept.push(file);
    if (file.id > maxId) maxId = file.id;
  }
  // Two-pass stored-name repair against the full name set, so a
  // regenerated name never collides with a later legitimate name.
  const allStoredNames = new Set<string>();
  for (const file of kept) {
    if (file.storedName) allStoredNames.add(file.storedName);
  }
  const assignedStoredNames = new Set<string>();
  for (let i = 0; i < kept.length; i += 1) {
    const file = kept[i];
    if (!file) continue;
    const storedName = file.storedName;
    if (!storedName) continue;
    if (assignedStoredNames.has(storedName)) {
      const taken = new Set<string>([...allStoredNames, ...assignedStoredNames]);
      const regenerated = regeneratedStoredName(file, taken);
      // Replace rather than mutate: other holders may share this record.
      kept[i] = { ...file, storedName: regenerated, available: false };
      assignedStoredNames.add(regenerated);
    } else {
      assignedStoredNames.add(storedName);
    }
  }
  const nextId = Math.max(saneNextId(catalog.nextId), saneNextId(floor), maxId + 1, 1);
  return { files: kept, nextId };
}

export interface ReserveIdsResult {
  catalog: Catalog;
  ids: number[];
}

/**
 * Reserve `count` ids from `catalog`, advancing its counter in the
 * returned catalog. Pure and synchronous: callers reserve before any
 * `await` that uses the ids (copying to a stored name derived from
 * the id, downloading, hashing), so concurrent work can never hand
 * out the same id twice. Reserved ids stay spent even when the work
 * using them fails or is cancelled; gaps in the sequence are safe.
 */
export function reserveCatalogIds(catalog: Catalog, count: number): ReserveIdsResult {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError('id count must be a non-negative integer');
  }
  const base = withNextIdAtLeast(catalog, 1);
  if (count === 0) return { catalog: base, ids: [] };
  const ids = Array.from({ length: count }, (_, i) => base.nextId + i);
  return { catalog: { ...base, nextId: base.nextId + count }, ids };
}

export interface AppendFilesResult {
  catalog: Catalog;
  added: LibraryFile[];
  skipped: LibraryFile[];
}

/**
 * Append records whose ids are not already present (first wins for
 * duplicates within `additions` too), advancing `nextId` past every
 * appended id. Existing records are never overwritten, so an append
 * landing after concurrent edits cannot drop or revert them. When
 * nothing is added the input catalog is returned unchanged.
 */
export function appendCatalogFiles(
  catalog: Catalog,
  additions: readonly LibraryFile[],
): AppendFilesResult {
  const taken = new Set(catalog.files.map((file) => file.id));
  const added: LibraryFile[] = [];
  const skipped: LibraryFile[] = [];
  for (const file of additions) {
    if (taken.has(file.id)) {
      skipped.push(file);
    } else {
      taken.add(file.id);
      added.push(file);
    }
  }
  if (added.length === 0) return { catalog, added, skipped };
  return {
    catalog: normalizeCatalog({ files: [...catalog.files, ...added], nextId: catalog.nextId }),
    added,
    skipped,
  };
}
