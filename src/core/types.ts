/**
 * Shared core types for darspack-mobile.
 *
 * These mirror the desktop LAN API JSON (/api/search, /api/subjects) so the
 * same shapes work for both the server client and the in-memory sample data.
 */
import { matchKey } from './normalize';

export type FileKind = 'جزوه' | 'نمونه\u200Cسوال' | 'کاربرگ' | 'تکلیف' | 'سایر';

export interface LibraryFile {
  id: number;
  name: string;
  subject: string | null;
  chapter: number | null;
  lesson: number | null;
  kind: FileKind | null;
  size: number;
  available: boolean;
  schoolYear?: string | null;
  note?: string;
  tags?: string[];
  importedAt?: string;
}

export interface SubjectSummary {
  id: number;
  name: string;
  count: number;
}

export interface SearchResponse {
  files: LibraryFile[];
  total: number;
  truncated: boolean;
}

export interface SubjectsResponse {
  subjects: SubjectSummary[];
  unclassified: number;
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
