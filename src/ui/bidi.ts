/**
 * Bidirectional text helpers (جهت متن) for mixed Persian/Latin lines.
 *
 * Persian UI text is right-aligned RTL; file names, model ids and
 * tool summaries are Latin LTR runs. Mixing them bare on one line
 * flips punctuation and truncation. Two tools:
 * - alignFor: paragraph alignment from the first strong character.
 * - ltr: wraps a known-LTR run (a file name, an id) in Unicode
 *   directional isolates so the bidi algorithm treats it as one unit
 *   inside surrounding RTL text.
 */

const RTL_STRONG = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LTR_STRONG = /[A-Za-z]/;

/** True when the first strong character in `text` is RTL (Persian/Arabic/Hebrew). */
export function isRtlText(text: string): boolean {
  for (const ch of text) {
    if (RTL_STRONG.test(ch)) return true;
    if (LTR_STRONG.test(ch)) return false;
  }
  return true; // no strong characters (digits/punctuation only): UI default is RTL
}

/** Paragraph alignment matching the text direction (app default: RTL right). */
export function alignFor(text: string): 'right' | 'left' {
  return isRtlText(text) ? 'right' : 'left';
}

/** Wrap a Latin run in directional isolates for safe embedding in RTL lines. */
export function ltr(text: string): string {
  return `\u2066${text}\u2069`;
}

/**
 * Isolate a run only when it needs it: a Latin file name, a model id or
 * a numeric address embedded in a Persian sentence. Pure Persian runs
 * pass through unchanged.
 */
export function ltrRun(text: string): string {
  if (!text) return text;
  return /[A-Za-z]/.test(text) || /^[0-9]/.test(text) ? ltr(text) : text;
}
