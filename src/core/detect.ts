/**
 * Content-based metadata detection (تشخیص فراداده از متن فایل).
 *
 * Port of desktop `core/detect.py`: infer subject / chapter / lesson /
 * kind from a small text sample (first pages of a PDF or the start of a
 * text file) plus the filename, with a confidence score per field.
 * The result is a SUGGESTION for the classification form only — nothing
 * is applied without the user saving the form.
 *
 * - subject: 0.60 in text, +0.15 in the title zone (first 300 chars),
 *   +0.10 per repeat (cap +0.20), +0.35 from the filename.
 * - chapter/lesson: 0.75 from text («فصل ۳»), 0.50 from filename.
 * - kind: 0.65 from text, 0.45 from filename, first table entry wins.
 *
 * Bands: high ≥ 0.75, medium ≥ 0.55, low ≥ 0.40; below 0.40 a field is
 * dropped. Two subjects within 0.10 are ambiguous and dropped.
 */
import { matchKey } from './normalize';
import {
  DEFAULT_SUBJECTS,
  KIND_HINT_KEYS,
  MAX_CHAPTER,
  NUMBER_WORDS,
  SUBJECT_ALIASES,
  countPhrase,
  findPhrasePositions,
  parseNumber,
  scanDigitNumbers,
} from './suggest';
import type { FileKind } from './types';

export const SAMPLE_CHARS = 4000;
export const MIN_LETTERS = 10;
export const MIN_SCORE = 0.4;
export const MEDIUM_SCORE = 0.55;
export const HIGH_SCORE = 0.75;
const TIE_MARGIN = 0.1;
const TITLE_ZONE = 300;

const W_SUBJECT_TEXT = 0.6;
const W_SUBJECT_TITLE = 0.15;
const W_SUBJECT_REPEAT = 0.1;
const W_SUBJECT_REPEAT_CAP = 0.2;
const W_SUBJECT_NAME = 0.35;
const W_NUMBER_TEXT = 0.75;
const W_NUMBER_NAME = 0.5;
const W_KIND_TEXT = 0.65;
const W_KIND_NAME = 0.45;

export type ConfidenceBand = 'high' | 'medium' | 'low' | 'none';
export type DetectionSource = 'content' | 'filename' | 'none';
export type DetectionField = 'subject' | 'chapter' | 'lesson' | 'kind';

export interface DetectionResult {
  subject: string | null;
  chapter: number | null;
  lesson: number | null;
  kind: FileKind | null;
  confidence: number;
  fieldConfidence: Partial<Record<DetectionField, number>>;
  source: DetectionSource;
  ambiguous: string[];
}

export function confidenceBand(score: number): ConfidenceBand {
  if (score >= HIGH_SCORE) return 'high';
  if (score >= MEDIUM_SCORE) return 'medium';
  if (score >= MIN_SCORE) return 'low';
  return 'none';
}

const LETTER_RE = /\p{L}/gu;

function isReadable(text: string): boolean {
  if (!text) return false;
  const letters = text.match(LETTER_RE);
  return letters !== null && letters.length >= MIN_LETTERS;
}

interface SubjectPair {
  key: string;
  name: string;
}

// One-entry memo: an import batch detects many files against the
// same subject list, and rebuilding pairs re-normalizes every name
// and alias per file.
let subjectPairCache: { key: string; pairs: SubjectPair[] } | null = null;

function subjectPairs(subjects: readonly string[] | undefined): SubjectPair[] {
  const names = subjects && subjects.length > 0 ? [...subjects] : [...DEFAULT_SUBJECTS];
  const cacheKey = names.join('\u0001');
  if (subjectPairCache && subjectPairCache.key === cacheKey) return subjectPairCache.pairs;
  const pairs: SubjectPair[] = names.map((name) => ({ key: matchKey(name), name }));
  const known = new Set(names.map((name) => matchKey(name)));
  for (const [alias, canonical] of Object.entries(SUBJECT_ALIASES)) {
    if (known.has(matchKey(canonical))) {
      pairs.push({ key: matchKey(alias), name: canonical });
    }
  }
  pairs.sort((a, b) => b.key.length - a.key.length);
  subjectPairCache = { key: cacheKey, pairs };
  return pairs;
}

function subjectScores(textKey: string, nameKey: string, pairs: SubjectPair[]): Map<string, number> {
  const scores = new Map<string, number>();
  for (const { key, name } of pairs) {
    if (!key) continue;
    const inText = countPhrase(textKey, key);
    const inName = countPhrase(nameKey, key);
    if (!inText && !inName) continue;
    let score = 0;
    if (inText) {
      score += W_SUBJECT_TEXT;
      score += Math.min(W_SUBJECT_REPEAT_CAP, W_SUBJECT_REPEAT * (inText - 1));
      if (textKey.indexOf(key) < TITLE_ZONE) score += W_SUBJECT_TITLE;
    }
    if (inName) score += W_SUBJECT_NAME;
    const capped = Math.min(1, score);
    const prev = scores.get(name) ?? 0;
    if (capped > prev) scores.set(name, capped);
  }
  return scores;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * The «فصل N» a page is ABOUT, not merely the first one it names.
 *
 * A فهرست listing «فصل ۱…۴» once each, then «فصل ۳» repeated in the body,
 * must yield 3. Most frequent wins; on a tie the filename's number wins
 * if it is among the tied ones, else the earliest — so a page naming
 * each number once behaves exactly like first-match.
 */
function majorityNumber(
  textKey: string,
  label: 'فصل' | 'درس',
  nameHint: number | null,
): number | null {
  if (!textKey) return null;
  const hits: Array<{ pos: number; num: number }> = [];
  for (const hit of scanDigitNumbers(textKey, label)) {
    if (hit.num >= 1 && hit.num <= MAX_CHAPTER) hits.push({ pos: hit.pos, num: hit.num });
  }
  const taken: Array<{ start: number; end: number }> = [];
  for (const [word, num] of NUMBER_WORDS) {
    const phrase = `${label} ${word}`;
    for (const pos of findPhrasePositions(textKey, phrase)) {
      if (taken.some((span) => span.start <= pos && pos < span.end)) continue;
      taken.push({ start: pos, end: pos + phrase.length });
      hits.push({ pos, num });
    }
  }
  if (hits.length === 0) return null;
  const counts = new Map<number, number>();
  const first = new Map<number, number>();
  for (const hit of hits) {
    counts.set(hit.num, (counts.get(hit.num) ?? 0) + 1);
    first.set(hit.num, Math.min(hit.pos, first.get(hit.num) ?? hit.pos));
  }
  const best = Math.max(...counts.values());
  const tied = [...counts.entries()].filter(([, c]) => c === best).map(([n]) => n);
  if (nameHint !== null && tied.includes(nameHint)) return nameHint;
  return tied.sort((a, b) => (first.get(a) ?? 0) - (first.get(b) ?? 0))[0] ?? null;
}

/**
 * Infer subject / chapter / lesson / kind from a text sample and the
 * filename stem. `subjects` follows the suggest() contract: undefined
 * or empty means the default junior-high list.
 */
export function detectFromText(
  sample: string,
  filenameStem: string,
  subjects?: readonly string[],
): DetectionResult {
  const textKey = isReadable(sample) ? matchKey(sample) : '';
  const nameKey = matchKey(filenameStem);
  const pairs = subjectPairs(subjects);

  const out: DetectionResult = {
    subject: null,
    chapter: null,
    lesson: null,
    kind: null,
    confidence: 0,
    fieldConfidence: {},
    source: 'none',
    ambiguous: [],
  };
  let usedText = false;

  // --- subject ---
  const scores = subjectScores(textKey, nameKey, pairs);
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked[0];
  if (top && top[1] >= MIN_SCORE) {
    const second = ranked[1];
    if (second && top[1] - second[1] < TIE_MARGIN) {
      out.ambiguous.push('subject');
    } else {
      out.subject = top[0];
      out.fieldConfidence.subject = round2(top[1]);
      usedText = Boolean(textKey) && countPhrase(textKey, matchKey(top[0])) > 0;
    }
  }

  // --- chapter / lesson number (majority over the sample) ---
  for (const field of ['chapter', 'lesson'] as const) {
    const label = field === 'chapter' ? 'فصل' : 'درس';
    const nameHint = parseNumber(nameKey, label);
    const fromText = majorityNumber(textKey, label, nameHint);
    if (fromText !== null) {
      out[field] = fromText;
      out.fieldConfidence[field] = W_NUMBER_TEXT;
      usedText = true;
      continue;
    }
    if (nameHint !== null) {
      out[field] = nameHint;
      out.fieldConfidence[field] = W_NUMBER_NAME;
    }
  }

  // --- kind (text beats filename, first table entry wins) ---
  let kindFromText = false;
  for (const [hintKey, kind] of KIND_HINT_KEYS) {
    if (countPhrase(textKey, hintKey) > 0) {
      out.kind = kind;
      out.fieldConfidence.kind = W_KIND_TEXT;
      kindFromText = true;
      break;
    }
  }
  if (out.kind === null) {
    for (const [hintKey, kind] of KIND_HINT_KEYS) {
      if (countPhrase(nameKey, hintKey) > 0) {
        out.kind = kind;
        out.fieldConfidence.kind = W_KIND_NAME;
        break;
      }
    }
  }
  usedText = usedText || kindFromText;

  const values = Object.values(out.fieldConfidence);
  out.confidence = round2(values.length > 0 ? Math.max(...values) : 0);
  out.source = usedText ? 'content' : values.length > 0 ? 'filename' : 'none';
  return out;
}
