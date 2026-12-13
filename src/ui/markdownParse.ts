/**
 * Minimal Markdown block parser (تحلیل‌گر مارک‌داون) for assistant
 * replies: headings, paragraphs, bullet/numbered lists, blockquotes,
 * fenced code and rules. Deliberately tolerant of streaming output —
 * an unclosed fence or emphasis marker renders as-is instead of
 * throwing. Inline parsing lives in MarkdownText.tsx.
 */

export type MdBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: Array<{ text: string; depth: number }> }
  | { type: 'quote'; text: string }
  | { type: 'code'; text: string }
  | { type: 'hr' };

const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const UL_RE = /^(\s*)[-*+]\s+(.*)$/;
const OL_RE = /^(\s*)\d+[.)]\s+(.*)$/;
const HR_RE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE_RE = /^```/;

function indentDepth(spaces: string): number {
  return Math.min(2, Math.floor(spaces.replace(/\t/g, '  ').length / 2));
}

export function parseMarkdown(text: string): MdBlock[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (FENCE_RE.test(line)) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_RE.test(lines[i] ?? '')) {
        code.push(lines[i] ?? '');
        i += 1;
      }
      i += 1; // closing fence (or EOF while streaming)
      blocks.push({ type: 'code', text: code.join('\n') });
      continue;
    }
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: (heading[1] as string).length, text: heading[2] ?? '' });
      i += 1;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] ?? '')) {
        quoted.push((lines[i] ?? '').replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', text: quoted.join('\n') });
      continue;
    }
    const ul = UL_RE.exec(line);
    const ol = OL_RE.exec(line);
    if (ul || ol) {
      const ordered = Boolean(ol && !ul);
      const items: Array<{ text: string; depth: number }> = [];
      while (i < lines.length) {
        const current = lines[i] ?? '';
        const m = ordered ? OL_RE.exec(current) : UL_RE.exec(current);
        if (!m) break;
        items.push({ text: m[2] ?? '', depth: indentDepth(m[1] ?? '') });
        i += 1;
        // Continuation lines belong to the current item.
        while (
          i < lines.length &&
          (lines[i] ?? '').trim() &&
          !UL_RE.test(lines[i] ?? '') &&
          !OL_RE.test(lines[i] ?? '') &&
          !HEADING_RE.test(lines[i] ?? '')
        ) {
          const last = items[items.length - 1];
          if (last) last.text += `\n${(lines[i] ?? '').trim()}`;
          i += 1;
        }
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }
    // Paragraph: consecutive plain lines joined with a space.
    const para: string[] = [line.trim()];
    i += 1;
    while (i < lines.length) {
      const next = lines[i] ?? '';
      if (
        !next.trim() ||
        FENCE_RE.test(next) ||
        HEADING_RE.test(next) ||
        UL_RE.test(next) ||
        OL_RE.test(next) ||
        HR_RE.test(next) ||
        /^\s*>/.test(next)
      ) {
        break;
      }
      para.push(next.trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: para.join(' ') });
  }
  return blocks;
}
