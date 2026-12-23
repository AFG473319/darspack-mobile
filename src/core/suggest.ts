/**
 * Metadata suggestions from Persian filenames (پیشنهاد فراداده).
 *
 * Port of desktop `core/suggest.py` including its classification
 * accuracy rules: subjects and chapter/lesson numbers match as WHOLE
 * WORDS (longest first, ordinals included), short subject aliases are
 * shared with content detection, and learned token→subject hints from
 * confirmed saves vote per subject (a tie suggests nothing).
 *
 * Every value is a suggestion for the classification form; nothing
 * here ever writes a stored subject.
 */
import { latinDigits, matchKey } from './normalize';
import type { FileKind } from './types';

// Default subject list (فهرست دروس دوره اول متوسطه); editable in the app later.
// The canonical science subject is «علوم تجربی» (the official textbook name);
// the bare «علوم» entry is gone so the two can never fight over the same
// filename — «علوم» still works as an alias (SUBJECT_ALIASES below).
export const DEFAULT_SUBJECTS: string[] = [
  'ریاضی', 'علوم تجربی', 'زیست‌شناسی', 'شیمی', 'فیزیک', 'زمین‌شناسی',
  'فارسی', 'عربی', 'دینی', 'انگلیسی',
  'مطالعات اجتماعی', 'هنر', 'کار و فناوری', 'تربیت بدنی',
  'آمادگی دفاعی', 'سلامت و بهداشت', 'تفکر و سبک زندگی',
];

/**
 * Short forms students actually type. An alias only counts when its
 * canonical name is in the active subject list, so a custom vocabulary
 * is never overridden by a default. Shared with content detection.
 */
export const SUBJECT_ALIASES: Record<string, string> = {
  'ریاضیات': 'ریاضی',
  'علوم': 'علوم تجربی',
  'اجتماعی': 'مطالعات اجتماعی',
  'زبان انگلیسی': 'انگلیسی',
  'سبک زندگی': 'تفکر و سبک زندگی',
  'زیست': 'زیست‌شناسی',
};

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
export const WORD_NUMBERS: Record<string, number> = {
  'یک': 1, 'دو': 2, 'سه': 3, 'چهار': 4, 'پنج': 5, 'شش': 6,
  'هفت': 7, 'هشت': 8, 'نه': 9, 'ده': 10, 'یازده': 11, 'دوازده': 12,
};

// Ordinal forms («فصل یکم», «درس دوم», «فصل سوم») next to the cardinals.
const ORDINALS: Record<string, number> = {
  'یکم': 1, 'اول': 1, 'دوم': 2, 'سوم': 3, 'چهارم': 4,
  'پنجم': 5, 'ششم': 6, 'هفتم': 7, 'هشتم': 8, 'نهم': 9,
  'دهم': 10, 'یازدهم': 11, 'دوازدهم': 12,
};

/** Cardinals + ordinals, longest word first, whole-word only. */
export const NUMBER_WORDS: Array<[string, number]> = Object.entries({
  ...WORD_NUMBERS,
  ...ORDINALS,
}).sort((a, b) => b[0].length - a[0].length);

export const MAX_CHAPTER = 40; // sanity bound — larger is not a school chapter
// درس reuses the same bound: junior-high books have at most ~12 of each.

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch);
}

/** Start indexes of whole-phrase occurrences (phrase = match-keyed text). */
export function findPhrasePositions(haystack: string, phrase: string): number[] {
  const out: number[] = [];
  if (!haystack || !phrase) return out;
  let from = 0;
  for (;;) {
    const idx = haystack.indexOf(phrase, from);
    if (idx < 0) return out;
    const before = idx > 0 ? haystack[idx - 1] : undefined;
    const afterIdx = idx + phrase.length;
    const after = afterIdx < haystack.length ? haystack[afterIdx] : undefined;
    if (!isWordChar(before) && !isWordChar(after)) out.push(idx);
    from = idx + phrase.length;
  }
}

/** Whole-phrase match on match-keyed text, never inside a longer word. */
export function hasPhrase(haystack: string, phrase: string): boolean {
  return findPhrasePositions(haystack, phrase).length > 0;
}

/** How many whole-phrase occurrences a match-keyed text holds. */
export function countPhrase(haystack: string, phrase: string): number {
  return findPhrasePositions(haystack, phrase).length;
}

export interface DigitHit {
  pos: number;
  end: number;
  num: number;
}

/**
 * All whole-word «فصل N» / «درس N» digit hits in a match-keyed text.
 * A number that does not end after two digits («فصل 123») is no hit at
 * all, and a label glued to a letter («فصلنامه») never matches.
 */
export function scanDigitNumbers(key: string, label: 'فصل' | 'درس'): DigitHit[] {
  const out: DigitHit[] = [];
  if (!key) return out;
  const re = label === 'فصل' ? /فصل\s*([0-9]{1,2})(?![0-9])/g : /درس\s*([0-9]{1,2})(?![0-9])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(key)) !== null) {
    if (isWordChar(key[m.index - 1])) continue;
    out.push({ pos: m.index, end: m.index + m[0].length, num: Number.parseInt(m[1] ?? '', 10) });
  }
  return out;
}

/**
 * «فصل ۳» / «فصل سه» / «فصل سوم» in match-keyed text → 1..MAX_CHAPTER.
 * Shared by the filename heuristic and content detection so the two
 * can never disagree on the same words.
 */
export function parseNumber(key: string, label: 'فصل' | 'درس'): number | null {
  if (!key) return null;
  const digit = scanDigitNumbers(key, label)[0];
  if (digit) {
    return digit.num >= 1 && digit.num <= MAX_CHAPTER ? digit.num : null;
  }
  for (const [word, num] of NUMBER_WORDS) {
    if (hasPhrase(key, `${label} ${word}`)) return num;
  }
  return null;
}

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

export interface LearnedHint {
  subject: string;
  hits: number;
}

/**
 * The subjects suggestions may pick: the library's own plus the defaults
 * (a library name wins over a default with the same match key). Keeping
 * the defaults alongside lets the first file of a default subject be
 * recognised too.
 */
export function activeSubjects(subjects?: readonly string[] | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of subjects ?? []) {
    const key = matchKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  for (const name of DEFAULT_SUBJECTS) {
    const key = matchKey(name);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

/**
 * Suggest {subject, chapter, lesson, kind, grade} from a filename stem.
 *
 * The stem carries no extension. Every value may be null. chapter is the
 * «فصل» number and lesson the «درس» number — separate fields because a
 * file may have either, both, or neither.
 *
 * `subjects` defaults to DEFAULT_SUBJECTS; pass an explicit (possibly
 * empty) list to use exactly that list instead. `learned` maps filename
 * tokens to confirmed subjects (see loadHintsFromVotes) and only fires
 * when the fixed list missed.
 */
export function suggestFromFilename(
  stem: string,
  subjects?: string[],
  learned?: Record<string, LearnedHint>,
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
    if (subjKey && hasPhrase(key, subjKey)) {
      out.subject = name;
      break;
    }
  }

  if (out.subject === null) {
    // Aliases only when the canonical name is in the active list.
    const active = new Set(subjectPairs.map((p) => p.name));
    const aliases = Object.entries(SUBJECT_ALIASES).sort((a, b) => b[0].length - a[0].length);
    for (const [alias, canonical] of aliases) {
      if (active.has(canonical) && hasPhrase(key, matchKey(alias))) {
        out.subject = canonical;
        break;
      }
    }
  }

  out.chapter = parseNumber(key, 'فصل');
  out.lesson = parseNumber(key, 'درس');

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

  // Learned token→subject memory (pre-fill only, like everything here).
  // Fires only when the fixed list missed and confirms lead by ≥ 2.
  if (out.subject === null && learned) {
    for (const token of key.split(' ')) {
      const entry = learned[token];
      if (entry && token.length >= 3 && entry.hits >= 2) {
        out.subject = entry.subject;
        break;
      }
    }
  }

  return out;
}

// --- Learned hints (یادگیری از تأیید کاربر) -----------------------------------
// Confirmed saves vote token→subject. Votes are tallied per subject, so a
// token used for several subjects keeps its history; suggest() consumes
// loadHintsFromVotes(), where a token's hits are its leader's margin over
// the runner-up — a tie yields no entry at all.

const CAMERA_PREFIXES: readonly string[] = [
  'img', 'dsc', 'scan', 'photo', 'screenshot', 'vid', 'doc',
];

/** Tokens that say nothing about a subject and must never be learned. */
export function isHintStopword(key: string): boolean {
  if (!key || key.length < 3 || /^\d+$/.test(key)) return true;
  if (key === 'فصل' || key === 'درس' || key === 'جزوه') return true;
  if (
    Object.prototype.hasOwnProperty.call(WORD_NUMBERS, key) ||
    Object.prototype.hasOwnProperty.call(ORDINALS, key)
  ) {
    return true;
  }
  for (const [hintKey] of KIND_HINT_KEYS) {
    if (key === hintKey || hintKey.split(' ').includes(key)) return true;
  }
  if ((GRADES as readonly string[]).includes(key)) return true;
  return CAMERA_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** token → subject display name → hits, as persisted on-device. */
export type HintVotes = Record<string, Record<string, number>>;

/** Record one confirmed token→subject vote. Returns a new votes object. */
export function voteHint(votes: HintVotes, token: string, subjectName: string): HintVotes {
  const key = matchKey(token);
  if (isHintStopword(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') {
    return votes;
  }
  const subject = subjectName.trim();
  if (!subject || subject === '__proto__' || subject === 'constructor' || subject === 'prototype') {
    return votes;
  }
  const forToken = Object.prototype.hasOwnProperty.call(votes, key) ? votes[key] ?? {} : {};
  const nextForToken = { ...forToken, [subject]: (forToken[subject] ?? 0) + 1 };
  return { ...votes, [key]: nextForToken };
}

/**
 * Leader-margin view of the votes: {token: {subject, hits}} where hits is
 * the leader's margin over the runner-up. A tie yields no entry.
 */
export function loadHintsFromVotes(votes: HintVotes): Record<string, LearnedHint> {
  const out: Record<string, LearnedHint> = {};
  for (const [token, tally] of Object.entries(votes)) {
    if (token === '__proto__' || token === 'constructor' || token === 'prototype') continue;
    const entries = Object.entries(tally)
      .filter(([subject]) => subject !== '__proto__' && subject !== 'constructor' && subject !== 'prototype')
      .sort((a, b) => b[1] - a[1]);
    const top = entries[0];
    if (!top) continue;
    const runnerUp = entries[1];
    const lead = top[1] - (runnerUp ? runnerUp[1] : 0);
    if (lead > 0) {
      Object.defineProperty(out, token, {
        value: { subject: top[0], hits: lead },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}
