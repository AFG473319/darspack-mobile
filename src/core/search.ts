/**
 * In-memory search over LibraryFile[] (جست‌وجو).
 *
 * Port of desktop `core/search.py`, adapted from SQL/LIKE to pure
 * in-memory filtering. Both the query and the stored fields go through
 * matchKey(), so «فصل ۳» finds «فصل 3», and «رياضي» (Arabic ي) finds
 * «ریاضی». Matching covers the filename, the subject name, tags, the
 * note and the kind — and a «فصل ۵»/«درس ۳» phrase also matches the
 * structured chapter/lesson fields, so classified files are found even
 * when their filename never mentions the word.
 *
 * Multi-token: the query's words are AND-ed together — every token must
 * match *somewhere*. Ranking: a prefix match on the first token beats a
 * contains match; ties break by importedAt descending (newest first,
 * missing values last), then by original order (stable).
 *
 * Deliberate difference from the desktop SQL: the note is matched through
 * matchKey() too (desktop matched it as stored, since there is no
 * note_norm column yet), so typing-style differences inside a note also
 * match — e.g. a note containing «رياضي» is found by searching «ریاضی».
 */
import { matchKey } from './normalize';
import { WORD_NUMBERS } from './suggest';
import type { FileKind, LibraryFile } from './types';

export interface SearchFilters {
  /**
   * Accepted for symmetry with id-based filters elsewhere, but IGNORED
   * by this in-memory search: LibraryFile carries the subject *name*
   * only, so there is nothing an id could be matched against here.
   * Use `subjectName` in-memory.
   */
  subjectId?: number | null;
  /** Filter to files classified under this subject name (matchKey-equal). */
  subjectName?: string | null;
  /** Filter to files of this canonical kind. */
  kind?: FileKind | null;
  /** Only files still missing their subject (the "finish your catalog" view). */
  unclassifiedOnly?: boolean;
}

export interface SearchToken {
  text: string;
  num: number | null;
  field: 'chapter' | 'lesson' | null;
}

export const MAX_TOKENS = 8; // a real query never has more; pasting never hangs it
export const MAX_TOKEN_LEN = 64; // a pasted paragraph is not a search term

// «فصل ۵» / «درس سه» become structured tokens: the number is matched
// against the chapter/lesson fields in addition to the text surfaces.
// Word numbers are tried longest-first so «دوازده» is never read as «دو».
// The lookahead rejects a number glued to a Persian letter («فصل ۳م»).
const PHRASE_RE =
  /(فصل|درس)\s*(\d{1,2}|دوازده|یازده|ده|نه|هشت|هفت|شش|پنج|چهار|سه|دو|یک)(?![\u0600-\u06FF])/g;

/**
 * Split a query into search tokens (the query is matchKey-normalized
 * first). Phrase tokens («فصل 5») stay atomic — one token, not two — and
 * carry structured `num`/`field`; plain words have both null. Empty
 * tokens are dropped and the list is capped at MAX_TOKENS.
 */
export function tokenizeQuery(query: string | null | undefined): SearchToken[] {
  const key = matchKey(query ?? '');
  const out: SearchToken[] = [];
  // Cap by code point, like Python string slicing (Persian text is BMP,
  // but stay faithful for any astral characters in pasted queries).
  const cap = (s: string): string =>
    Array.from(s).slice(0, MAX_TOKEN_LEN).join('');

  const addPlain = (text: string): void => {
    for (const word of text.split(/\s+/)) {
      if (word) out.push({ text: cap(word), num: null, field: null });
    }
  };

  PHRASE_RE.lastIndex = 0;
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = PHRASE_RE.exec(key)) !== null) {
    addPlain(key.slice(pos, m.index));
    const raw = m[2] ?? '';
    const num = /^\d+$/.test(raw)
      ? Number.parseInt(raw, 10)
      : (WORD_NUMBERS[raw] ?? 0);
    out.push({
      text: cap((m[0] ?? '').trim()),
      num,
      field: m[1] === 'فصل' ? 'chapter' : 'lesson',
    });
    pos = m.index + (m[0]?.length ?? 0);
  }
  addPlain(key.slice(pos));
  return out.slice(0, MAX_TOKENS);
}

/** Normalized searchable surfaces, computed once per file record. */
const surfacesByFile = new WeakMap<LibraryFile, string[]>();

function surfacesFor(file: LibraryFile): string[] {
  let surfaces = surfacesByFile.get(file);
  if (!surfaces) {
    surfaces = [
      matchKey(file.name),
      matchKey(file.originalName ?? ''),
      matchKey(file.subject ?? ''),
      matchKey(file.kind ?? ''),
      matchKey(file.note ?? ''),
      ...(file.tags ?? []).map((tag) => matchKey(tag)),
    ];
    surfacesByFile.set(file, surfaces);
  }
  return surfaces;
}

function tokenMatches(file: LibraryFile, token: SearchToken): boolean {
  if (token.num !== null && token.field === 'chapter' && file.chapter === token.num) {
    return true;
  }
  if (token.num !== null && token.field === 'lesson' && file.lesson === token.num) {
    return true;
  }
  const surfaces = surfacesFor(file);
  for (let i = 0; i < surfaces.length; i += 1) {
    if (surfaces[i]?.includes(token.text)) return true;
  }
  return false;
}

/** ISO timestamp descending; missing/empty importedAt sorts last. */
function compareImportedAtDesc(a: string | undefined, b: string | undefined): number {
  const aTime = a && a.length > 0 ? a : null;
  const bTime = b && b.length > 0 ? b : null;
  if (aTime === null && bTime === null) return 0;
  if (aTime === null) return 1; // a sorts last
  if (bTime === null) return -1; // b sorts last
  if (aTime === bTime) return 0;
  return aTime > bTime ? -1 : 1;
}

/**
 * Search `files` with a free-text query and optional filters.
 * Returns a new array (input is never mutated), ranked as described in
 * the module docstring. An empty/whitespace query lists everything that
 * passes the filters, newest first.
 */
export function searchFiles(
  files: readonly LibraryFile[],
  query: string,
  filters: SearchFilters = {},
): LibraryFile[] {
  const tokens = tokenizeQuery(query);
  const subjectKey =
    filters.subjectName != null && filters.subjectName !== ''
      ? matchKey(filters.subjectName)
      : null;

  const candidates: LibraryFile[] = [];
  const ranks: number[] = [];
  const originalIndexes: number[] = [];
  const firstToken = tokens[0];
  files.forEach((file, index) => {
    // `subjectId` is not consulted here — see SearchFilters.
    if (subjectKey !== null && matchKey(file.subject ?? '') !== subjectKey) return;
    if (filters.kind != null && file.kind !== filters.kind) return;
    if (filters.unclassifiedOnly && file.subject) return;
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token && !tokenMatches(file, token)) return;
    }
    const nameKey = surfacesFor(file)[0] ?? '';
    // Prefix rank on the FIRST token only — later tokens are filters,
    // not ranking signals (same rule as desktop search).
    ranks.push(firstToken && nameKey.startsWith(firstToken.text) ? 0 : 1);
    originalIndexes.push(index);
    candidates.push(file);
  });

  const order = candidates.map((_file, i) => i);
  order.sort((a, b) => {
    // Empty query: every rank is 1 here, so ordering falls through to
    // recency — matching the desktop "empty query lists everything,
    // newest first" rule.
    if (ranks[a] !== ranks[b]) return (ranks[a] ?? 1) - (ranks[b] ?? 1);
    const byRecency = compareImportedAtDesc(candidates[a]?.importedAt, candidates[b]?.importedAt);
    if (byRecency !== 0) return byRecency;
    return (originalIndexes[a] ?? 0) - (originalIndexes[b] ?? 0); // stable for fully equal keys
  });

  const result: LibraryFile[] = [];
  for (let i = 0; i < order.length; i += 1) {
    const file = candidates[order[i] ?? 0];
    if (file) result.push(file);
  }
  return result;
}

/** How many files still have no subject (for the status bar nudge). */
export function unclassifiedCount(files: readonly LibraryFile[]): number {
  return files.reduce((count, file) => count + (file.subject ? 0 : 1), 0);
}

/**
 * Count files per subject name, for the filter sheet.
 *
 * Returns plain {name, count} pairs. Ordered by count descending (ties
 * keep first-appearance order). Unclassified files are excluded; see
 * unclassifiedCount() for those.
 */
export function countBySubject(
  files: readonly LibraryFile[],
): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const file of files) {
    if (!file.subject) continue;
    counts.set(file.subject, (counts.get(file.subject) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}
