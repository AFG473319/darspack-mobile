/**
 * Persian text normalization (نرمال‌سازی متن فارسی).
 *
 * Port of `src/darspack/core/normalize.py` from desktop DarsPack.
 * Display keeps the user's original text exactly as typed. These helpers
 * build *match keys* instead — used for search and for comparing file
 * names — so that typing style never changes what matches:
 *
 * - Arabic ي/ك become Persian ی/ک («رياضي» finds «ریاضی»)
 * - Arabic and Persian digits become Latin digits («فصل ۳» matches «فصل 3»)
 * - diacritics (اعراب) and tatweel (کشیده) are removed
 * - ZWNJ (نیم‌فاصله, U+200C) is treated as a space, so «نمونه‌سوال»
 *   matches «نمونه سوال»
 * - whitespace collapses to single spaces
 */

/** Zero-width non-joiner (نیم‌فاصله). */
export const ZWNJ = '\u200C';

// Arabic letters commonly mistyped for their Persian equivalents:
// ي U+064A → ی U+06CC, ك U+0643 → ک U+06A9, ة U+0629 / ۀ U+06C0 → ه U+0647.
const AR_TO_FA: Readonly<Record<string, string>> = {
  '\u064A': '\u06CC',
  '\u0643': '\u06A9',
  '\u06C0': '\u0647',
  '\u0629': '\u0647',
};

// All ten Arabic-Indic (٠١٢٣٤٥٦٧٨٩, U+0660–U+0669) and Extended
// Arabic-Indic / Persian (۰۱۲۳۴۵۶۷۸۹, U+06F0–U+06F9) digits → ASCII 0-9.
const TO_LATIN_DIGIT: ReadonlyMap<string, string> = new Map(
  [...'۰۱۲۳۴۵۶۷۸۹', ...'٠١٢٣٤٥٦٧٨٩'].map((ch, i) => [ch, String(i % 10)]),
);
const TO_PERSIAN_DIGIT: ReadonlyMap<string, string> = new Map(
  [...'0123456789'].map((ch, i) => [ch, '۰۱۲۳۴۵۶۷۸۹'[i] as string]),
);

const AR_TO_FA_RE = /[\u064A\u0643\u06C0\u0629]/g;
const TO_LATIN_RE = /[\u06F0-\u06F9\u0660-\u0669]/g;
const TO_PERSIAN_RE = /[0-9]/g;
// Combining marks U+064B–U+065F (fatha, kasra, sukun, shadda, tanwin, …),
// U+0670 (superscript alef) and U+0640 (tatweel). The range stops at
// U+065F, so Arabic-Indic digits (U+0660+) are not eaten here.
const DIACRITICS_AND_TATWEEL_RE = /[\u064B-\u065F\u0670\u0640]/g;
const ZWNJ_RE = /\u200C/g;
const WHITESPACE_RE = /\s+/g;

/** Convert Persian/Arabic digits to Latin digits. */
export function latinDigits(text: string | null | undefined): string {
  if (!text) return '';
  return text.replace(TO_LATIN_RE, (ch) => TO_LATIN_DIGIT.get(ch) ?? ch);
}

/** Convert Latin digits to Persian digits (for UI display). */
export function persianDigits(text: string | null | undefined): string {
  if (!text) return '';
  return text.replace(TO_PERSIAN_RE, (ch) => TO_PERSIAN_DIGIT.get(ch) ?? ch);
}

// Bounded cache of normalized strings. Catalog fields and search
// queries repeat heavily across keystrokes and commits; the cap keeps
// memory flat even with unbounded user text.
const NORMALIZE_CACHE_LIMIT = 4096;
const normalizeCache = new Map<string, string>();
let normalizeRuns = 0;
let normalizeHits = 0;

/** Normalization work since process start. */
export function getNormalizationStats(): { passes: number; hits: number } {
  return { passes: normalizeRuns, hits: normalizeHits };
}

/** Canonical form used for matching keys (see module docstring). */
export function normalize(text: string | null | undefined): string {
  if (!text) return '';
  const cached = normalizeCache.get(text);
  if (cached !== undefined) {
    normalizeHits += 1;
    return cached;
  }
  normalizeRuns += 1;
  // Disjoint character sets, so sequential passes give exactly what the
  // Python single translation table gave.
  const value = text
    .normalize('NFC')
    .replace(AR_TO_FA_RE, (ch) => AR_TO_FA[ch] ?? ch)
    .replace(TO_LATIN_RE, (ch) => TO_LATIN_DIGIT.get(ch) ?? ch)
    .replace(ZWNJ_RE, ' ')
    .replace(DIACRITICS_AND_TATWEEL_RE, '')
    .replace(WHITESPACE_RE, ' ')
    .trim();
  if (normalizeCache.size >= NORMALIZE_CACHE_LIMIT) {
    const oldest = normalizeCache.keys().next().value;
    if (oldest !== undefined) normalizeCache.delete(oldest);
  }
  normalizeCache.set(text, value);
  return value;
}

/** normalize + lowercase — the key for names, tags, subjects, queries. */
export function matchKey(text: string | null | undefined): string {
  if (!text) return '';
  // Python used str.casefold(); for Persian/Latin filenames,
  // String.toLowerCase() behaves the same.
  return normalize(text).toLowerCase();
}
