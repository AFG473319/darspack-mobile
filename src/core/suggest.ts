/**
 * Metadata suggestions from Persian filenames (پیشنهاد فراداده).
 *
 * Port of desktop `core/suggest.py`, minus the SQLite "learned hints"
 * (hint_rules) store — the learned-hint parts stay server-side. Note that
 * this preserves two pinned desktop quirks:
 * - word numbers are tried by substring in dict order, so «فصل دوازده»
 *   suggests chapter 2 («فصل دو» hits first), never 12;
 * - subjects match by substring, so «هنرستان» suggests «هنر».
 * Both are locked by desktop tests; change them only on purpose, together
 * with the tests.
 */
import { latinDigits, matchKey } from './normalize';
import type { FileKind } from './types';

// Default subject list (فهرست دروس دوره اول متوسطه); editable in the app later.
// The canonical science subject is «علوم تجربی» (the official textbook name —
// design decision 2026-10-24): the bare «علوم» entry is gone so the two can
// never fight over the same filename.
export const DEFAULT_SUBJECTS: string[] = [
  'ریاضی', 'علوم تجربی', 'فارسی', 'عربی', 'دینی', 'انگلیسی',
  'مطالعات اجتماعی', 'هنر', 'کار و فناوری', 'تربیت بدنی',
  'آمادگی دفاعی', 'سلامت و بهداشت', 'تفکر و سبک زندگی', 'کارگاه',
];

// Keyword → file kind (نوع فایل). Keys are matched after normalization,
// so «نمونه‌سوال» with a half-space also matches the «نمونه سوال» key.
// Insertion order matters: the first matching hint wins.
const KIND_HINTS: Readonly<Record<string, FileKind>> = {
  'نمونه سوال': 'نمونه\u200Cسوال', 'نمونه سوالات': 'نمونه\u200Cسوال',
  'امتحان': 'نمونه\u200Cسوال', 'آزمون': 'نمونه\u200Cسوال',
  'بانک سوال': 'نمونه\u200Cسوال', 'سوالات': 'نمونه\u200Cسوال', 'سوال': 'نمونه\u200Cسوال',
  'تست': 'نمونه\u200Cسوال',
  'جزوه': 'جزوه', 'خلاصه': 'جزوه', 'جزوات': 'جزوه',
  'مرور': 'جزوه', 'جمع بندی': 'جزوه', 'فرمول': 'جزوه',
  'کاربرگ': 'کاربرگ', 'ورقه': 'کاربرگ',
  'تکلیف': 'تکلیف', 'تمرین': 'تکلیف', 'پروژه': 'تکلیف', 'مشی': 'تکلیف',
};

// «فصل سه» style chapter words (school books have up to 12+ chapters).
// Iteration order is significant — see the module docstring quirk note.
export const WORD_NUMBERS: Record<string, number> = {
  'یک': 1, 'دو': 2, 'سه': 3, 'چهار': 4, 'پنج': 5, 'شش': 6,
  'هفت': 7, 'هشت': 8, 'نه': 9, 'ده': 10, 'یازده': 11, 'دوازده': 12,
};

const CHAPTER_RE = /فصل\s*([0-9]{1,2})/;
const LESSON_RE = /درس\s*([0-9]{1,2})/;
export const MAX_CHAPTER = 40; // sanity bound — larger is not a school chapter
// درس reuses the same bound: junior-high books have at most ~12 of each.

// Grade words in filenames («نمونه سوال ریاضی نهم»); a display hint only.
const GRADES: readonly string[] = ['نهم', 'هشتم', 'هفتم'];

// Pre-normalized lookup tables: matchKey() is the expensive part and these
// are constants, so normalize once at load instead of once per filename
// per hint. Insertion order is kept — the first match wins.
export const KIND_HINT_KEYS: Array<[string, FileKind]> = Object.entries(KIND_HINTS)
  .map(([hint, kind]) => [matchKey(hint), kind] as [string, FileKind]);

interface SubjectKeyPair {
  key: string;
  name: string;
}

// Longest match first: «علوم تجربی» must beat any shorter overlap, and a
// custom subject list gets the same courtesy.
const DEFAULT_SUBJECT_KEYS: SubjectKeyPair[] = DEFAULT_SUBJECTS
  .map((name) => ({ key: matchKey(name), name }))
  .sort((a, b) => b.key.length - a.key.length);

export interface FilenameSuggestion {
  subject: string | null;
  chapter: number | null;
  lesson: number | null;
  kind: FileKind | null;
  grade: string | null;
}

function parseChapterOrLesson(
  key: string,
  label: 'فصل' | 'درس',
): number | null {
  const re = label === 'فصل' ? CHAPTER_RE : LESSON_RE;
  const m = re.exec(key);
  const digits = m?.[1];
  if (digits !== undefined && Number.parseInt(digits, 10) <= MAX_CHAPTER) {
    return Number.parseInt(digits, 10);
  }
  // Word-number fallback («فصل سه»). Substring match in dict order — the
  // pinned desktop quirk documented at the top of this file.
  for (const [word, num] of Object.entries(WORD_NUMBERS)) {
    if (key.includes(`${label} ${word}`)) return num;
  }
  return null;
}

/**
 * Suggest {subject, chapter, lesson, kind, grade} from a filename stem.
 *
 * The stem carries no extension. Every value may be null. chapter is the
 * «فصل» number and lesson the «درس» number — separate fields because a
 * file may have either, both, or neither.
 *
 * `subjects` defaults to DEFAULT_SUBJECTS; pass an explicit (possibly
 * empty) list to use exactly that list instead.
 */
export function suggestFromFilename(
  stem: string,
  subjects?: string[],
): FilenameSuggestion {
  const key = matchKey(latinDigits(stem));
  const out: FilenameSuggestion = {
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    grade: null,
  };

  const subjectPairs: SubjectKeyPair[] = subjects === undefined
    ? DEFAULT_SUBJECT_KEYS
    : subjects
      .map((name) => ({ key: matchKey(name), name }))
      .sort((a, b) => b.key.length - a.key.length);
  for (const { key: subjKey, name } of subjectPairs) {
    if (subjKey && key.includes(subjKey)) {
      out.subject = name;
      break;
    }
  }

  out.chapter = parseChapterOrLesson(key, 'فصل');
  out.lesson = parseChapterOrLesson(key, 'درس');

  for (const [hintKey, kind] of KIND_HINT_KEYS) {
    if (hintKey && key.includes(hintKey)) {
      out.kind = kind;
      break;
    }
  }

  for (const grade of GRADES) {
    if (key.includes(grade)) {
      out.grade = grade;
      break;
    }
  }

  return out;
}
