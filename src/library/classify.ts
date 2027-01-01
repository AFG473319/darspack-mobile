/**
 * Classification drafts (پیش‌نویس دسته‌بندی) — pure helpers shared by the
 * import review and the edit screen.
 *
 * The values a form starts with, never what gets saved on their own:
 * a freshly imported file keeps `subject: null` in the catalog until the
 * user saves the review form, even though the form pre-fills the
 * filename suggestion.
 */
import type { DetectionResult } from '../core/detect';
import { latinDigits, matchKey } from '../core/normalize';
import { DEFAULT_SUBJECTS, suggestFromFilename } from '../core/suggest';
import type { HintVotes, LearnedHint } from '../core/suggest';
import type { FileKind, LibraryFile } from '../core/types';
import { stemOf } from './filenames';
import {
  MAX_CATALOG_FIELD_CHARS,
  MAX_CATALOG_NAME_CHARS,
  MAX_CATALOG_NOTE_CHARS,
  MAX_CATALOG_TAG_CHARS,
  MAX_CATALOG_TAGS,
} from './catalog';

export interface ClassifyValues {
  subject: string | null;
  chapter: number | null;
  lesson: number | null;
  kind: FileKind | null;
  tags: string[];
  note: string;
  schoolYear: string | null;
  name: string;
}

/**
 * Subject choices for the picker: the built-in list first, then any
 * subject already used in the library that is not on it (so a custom
 * subject stays selectable in later edits). Compared by match key.
 */
export function subjectChoices(files: readonly LibraryFile[]): string[] {
  const out: string[] = [...DEFAULT_SUBJECTS];
  const seen = new Set(DEFAULT_SUBJECTS.map((s) => matchKey(s)));
  for (const file of files) {
    const subject = file.subject?.trim();
    if (!subject) continue;
    const key = matchKey(subject);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(subject);
  }
  return out;
}

/** Draft pre-filled with the filename suggestion for a new import. */
export function suggestionDraft(
  name: string,
  subjects: readonly string[],
  learned?: Record<string, LearnedHint>,
): ClassifyValues {
  const suggestion = suggestFromFilename(stemOf(name), [...subjects], learned);
  return {
    subject: suggestion.subject,
    chapter: suggestion.chapter,
    lesson: suggestion.lesson,
    // The desktop classify combo always holds a kind (سایر default).
    kind: suggestion.kind ?? 'سایر',
    tags: [],
    note: '',
    schoolYear: null,
    name,
  };
}

/**
 * Draft for the import review: filename suggestion first, then any
 * fields content detection found (they describe the file itself, so
 * they win over the name). Still only a pre-fill — the user saves.
 */
export function draftFromDetection(
  name: string,
  subjects: readonly string[],
  detection: DetectionResult | null | undefined,
  learned?: Record<string, LearnedHint>,
): ClassifyValues {
  const draft = suggestionDraft(name, subjects, learned);
  if (!detection || detection.source === 'none') return draft;
  if (detection.subject) draft.subject = detection.subject;
  if (detection.chapter !== null) draft.chapter = detection.chapter;
  if (detection.lesson !== null) draft.lesson = detection.lesson;
  if (detection.kind) draft.kind = detection.kind;
  return draft;
}

/**
 * Tokens a confirmed save teaches the hint store: the filename stem's
 * words, in match-key form (stopwords are filtered by voteHint itself).
 */
export function hintTokensFor(name: string): string[] {
  return matchKey(stemOf(name)).split(' ').filter(Boolean);
}

/** Learned-hint votes type re-exported for the store layer. */
export type { HintVotes };

/**
 * Bulk-edit values (ویرایش گروهی), mirroring the desktop bulk dialog:
 * `undefined` means «بدون تغییر» (leave unchanged); an explicit null
 * clears the field. Kind has no clear option in bulk (desktop parity).
 */
export interface BulkApplyValues {
  subject: string | null | undefined;
  chapter: number | null | undefined;
  lesson: number | null | undefined;
  kind: FileKind | undefined;
  schoolYear: string | null | undefined;
}

/** Draft initialized from a stored record (edit screen). */
export function draftFromFile(file: LibraryFile): ClassifyValues {
  return {
    subject: file.subject,
    chapter: file.chapter,
    lesson: file.lesson,
    kind: file.kind ?? 'سایر',
    tags: [...(file.tags ?? [])],
    note: file.note ?? '',
    schoolYear: file.schoolYear ?? null,
    name: file.name,
  };
}

/**
 * Parse a chapter/lesson text input (Persian digits allowed) to a
 * number or null. Bounds match the desktop spinbox (0..40, 0 = unset).
 */
export function parseChapterLesson(text: string): number | null {
  const latin = latinDigits(text);
  const digits = latin.replace(/[^\d]/g, '').slice(0, 2);
  if (!digits) return null;
  const value = Number.parseInt(digits, 10);
  return Number.isFinite(value) && value >= 1 && value <= 40 ? value : null;
}

/**
 * Canonical display form for a typed subject: if a known subject has
 * the same match key (Arabic ي vs Persian ی, spacing, case), reuse its
 * spelling — the equivalent of the desktop subjects table's
 * normalized-unique constraint. Unknown subjects keep the typed text.
 */
export function canonicalSubject(
  subject: string,
  knownSubjects: readonly string[],
): string {
  const trimmed = subject.trim();
  const key = matchKey(trimmed);
  if (!key) return trimmed;
  for (const known of knownSubjects) {
    if (matchKey(known) === key) return known;
  }
  return trimmed;
}

/** Split a tags text input on commas (Latin or Persian) into a clean list. */
export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,،]/)) {
    const tag = part.trim();
    if (!tag) continue;
    const key = matchKey(tag);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

/** Field-level limits matching catalog coercion, checked before a draft is committed. */
export type ClassifyLimitIssue =
  | 'name'
  | 'subject'
  | 'schoolYear'
  | 'note'
  | 'tagsCount'
  | 'tagLength';

/** Returns the first field limit `values` would exceed on catalog save, or null. */
export function classifyLimitIssue(
  values: Pick<ClassifyValues, 'name' | 'subject' | 'schoolYear' | 'note' | 'tags'>,
): ClassifyLimitIssue | null {
  if ((values.name ?? '').length > MAX_CATALOG_NAME_CHARS) return 'name';
  if (values.subject && values.subject.length > MAX_CATALOG_FIELD_CHARS) return 'subject';
  if (values.schoolYear && values.schoolYear.length > MAX_CATALOG_FIELD_CHARS) return 'schoolYear';
  if ((values.note ?? '').length > MAX_CATALOG_NOTE_CHARS) return 'note';
  if (values.tags.length > MAX_CATALOG_TAGS) return 'tagsCount';
  if (values.tags.some((tag) => tag.length > MAX_CATALOG_TAG_CHARS)) return 'tagLength';
  return null;
}

export function classifyLimitIssueMessage(issue: ClassifyLimitIssue): string {
  switch (issue) {
    case 'name':
      return `نام فایل نمی‌تواند بیشتر از ${MAX_CATALOG_NAME_CHARS} نویسه باشد.`;
    case 'subject':
      return `نام درس نمی‌تواند بیشتر از ${MAX_CATALOG_FIELD_CHARS} نویسه باشد.`;
    case 'schoolYear':
      return `سال تحصیلی نمی‌تواند بیشتر از ${MAX_CATALOG_FIELD_CHARS} نویسه باشد.`;
    case 'note':
      return `یادداشت نمی‌تواند بیشتر از ${MAX_CATALOG_NOTE_CHARS} نویسه باشد؛ متن طولانی‌تر ذخیره نمی‌شود.`;
    case 'tagsCount':
      return `هر فایل حداکثر ${MAX_CATALOG_TAGS} برچسب می‌تواند داشته باشد؛ تعداد برچسب‌ها را کم کنید.`;
    case 'tagLength':
      return `هر برچسب نمی‌تواند بیشتر از ${MAX_CATALOG_TAG_CHARS} نویسه باشد.`;
  }
}
