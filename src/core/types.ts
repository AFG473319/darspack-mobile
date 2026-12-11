/**
 * Shared core types for darspack-mobile.
 *
 * A LibraryFile is one file in the on-device library: the metadata record
 * for a file copied into the app's own storage. `available` reflects
 * whether the stored copy was present the last time it was checked.
 */
import { matchKey } from './normalize';

export type FileKind = 'جزوه' | 'نمونه\u200Cسوال' | 'کاربرگ' | 'تکلیف' | 'سایر';

export interface LibraryFile {
  id: number;
  /** Display name (user-editable; seeded from the original file name). */
  name: string;
  /** File name as imported, never altered (matching/dedup key source). */
  originalName?: string;
  /** File name inside the library/trash folder (unique, generated at import). */
  storedName?: string;
  subject: string | null;
  chapter: number | null;
  lesson: number | null;
  kind: FileKind | null;
  size: number;
  /** SHA-256 hex of the stored content, when computed at import. */
  hash?: string | null;
  available: boolean;
  schoolYear?: string | null;
  note?: string;
  tags?: string[];
  importedAt?: string;
  /** ISO timestamp when moved to trash; absent/null while active. */
  deletedAt?: string | null;
}

/** Canonical file kinds (نوع فایل) — keep in lockstep with the server. */
export const ALLOWED_KINDS: readonly FileKind[] = [
  'جزوه',
  'نمونه\u200Cسوال',
  'کاربرگ',
  'تکلیف',
  'سایر',
];

/**
 * Map user/import kind text to a canonical ALLOWED_KINDS value, or null.
 *
 * Port of `resolve_kind` in desktop `core/db.py`. Accepts Arabic letters /
 * space vs ZWNJ (e.g. «نمونه سوال» → «نمونه‌سوال») so imports and API inputs
 * never produce a non-canonical kind.
 */
export function resolveKind(text: unknown): FileKind | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if ((ALLOWED_KINDS as readonly string[]).includes(trimmed)) {
    return trimmed as FileKind;
  }
  const key = matchKey(trimmed);
  for (const allowed of ALLOWED_KINDS) {
    if (matchKey(allowed) === key) return allowed;
  }
  return null;
}
