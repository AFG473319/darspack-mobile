/**
 * Minimal Markdown block parser (تحلیل‌گر مارک‌داون) for assistant
 * replies: headings, paragraphs, bullet/numbered lists, blockquotes,
 * fenced code and rules. Deliberately tolerant of streaming output —
 * an unclosed fence or emphasis marker renders as-is instead of
 * throwing. Inline parsing lives in MarkdownText.tsx.
 *
 * Results are cached by exact text (bounded), and append-only growth
 * reuses every block before the last one: the parser works strictly
 * top-down, so a block already followed by another block can never
 * change when more text arrives — only the final, still-growing block
 * is re-parsed. Cached blocks are shared between parses and must be
 * treated as immutable by callers.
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

/** Exact-text results kept for re-renders and remounts. */
const CACHE_LIMIT = 64;

interface ParsedMarkdown {
  blocks: MdBlock[];
  /** Offset (in the normalized text) where the last block starts. */
  lastBlockStart: number;
}

const parseCache = new Map<string, ParsedMarkdown>();
let lastParsed: { text: string; result: ParsedMarkdown } | null = null;

function indentDepth(spaces: string): number {
  return Math.min(2, Math.floor(spaces.replace(/\t/g, '  ').length / 2));
}

function parseNormalized(text: string): ParsedMarkdown {
  const lines = text.split('\n');
  const lineOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineOffsets.push(offset);
    offset += line.length + 1;
  }
  const blocks: MdBlock[] = [];
  const blockStartLines: number[] = [];
  const pushBlock = (block: MdBlock, startLine: number): void => {
    blocks.push(block);
    blockStartLines.push(startLine);
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const startLine = i;
    if (FENCE_RE.test(line)) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_RE.test(lines[i] ?? '')) {
        code.push(lines[i] ?? '');
        i += 1;
      }
      i += 1; // closing fence (or EOF while streaming)
      pushBlock({ type: 'code', text: code.join('\n') }, startLine);
      continue;
    }
    if (HR_RE.test(line)) {
      pushBlock({ type: 'hr' }, startLine);
      i += 1;
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading) {
      pushBlock({ type: 'heading', level: (heading[1] as string).length, text: heading[2] ?? '' }, startLine);
      i += 1;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] ?? '')) {
        quoted.push((lines[i] ?? '').replace(/^\s*>\s?/, ''));
        i += 1;
      }
      pushBlock({ type: 'quote', text: quoted.join('\n') }, startLine);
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
      pushBlock({ type: 'list', ordered, items }, startLine);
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
    pushBlock({ type: 'paragraph', text: para.join(' ') }, startLine);
  }
  const lastStartLine = blockStartLines[blockStartLines.length - 1];
  return {
    blocks,
    lastBlockStart: lastStartLine != null ? (lineOffsets[lastStartLine] ?? 0) : 0,
  };
}

export function parseMarkdown(text: string): MdBlock[] {
  const normalized = text.replace(/\r\n/g, '\n');
  const cached = parseCache.get(normalized);
  if (cached) {
    parseCache.delete(normalized);
    parseCache.set(normalized, cached);
    lastParsed = { text: normalized, result: cached };
    return cached.blocks;
  }

  let result: ParsedMarkdown;
  const prev = lastParsed;
  if (
    prev &&
    prev.result.lastBlockStart > 0 &&
    normalized.length > prev.text.length &&
    normalized.startsWith(prev.text)
  ) {
    // Append-only growth: reuse the blocks before the previous last
    // block verbatim and parse from that block's first line onward.
    const stableBlocks = prev.result.blocks.slice(0, -1);
    const tail = parseNormalized(normalized.slice(prev.result.lastBlockStart));
    result = {
      blocks: [...stableBlocks, ...tail.blocks],
      lastBlockStart:
        tail.blocks.length > 0
          ? prev.result.lastBlockStart + tail.lastBlockStart
          : prev.result.lastBlockStart,
    };
  } else {
    result = parseNormalized(normalized);
  }

  parseCache.set(normalized, result);
  if (parseCache.size > CACHE_LIMIT) {
    const oldest = parseCache.keys().next().value;
    if (oldest !== undefined) parseCache.delete(oldest);
  }
  lastParsed = { text: normalized, result };
  return result.blocks;
}

/** Structural equality of two blocks (list items compared by value). */
export function mdBlocksEqual(a: MdBlock, b: MdBlock): boolean {
  if (a === b) return true;
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'heading':
      return b.type === 'heading' && a.level === b.level && a.text === b.text;
    case 'paragraph':
      return b.type === 'paragraph' && a.text === b.text;
    case 'quote':
      return b.type === 'quote' && a.text === b.text;
    case 'code':
      return b.type === 'code' && a.text === b.text;
    case 'hr':
      return true;
    case 'list':
      return (
        b.type === 'list' &&
        a.ordered === b.ordered &&
        a.items.length === b.items.length &&
        a.items.every((item, i) => {
          const other = b.items[i];
          return other != null && item.text === other.text && item.depth === other.depth;
        })
      );
    default:
      return false;
  }
}

/**
 * Parse `nextText`, reusing the previous parse's block objects wherever
 * the block at the same position is unchanged, so memoized block views
 * keep their identity across streaming updates.
 */
export function parseMarkdownIncremental(
  previousText: string,
  previousBlocks: readonly MdBlock[],
  nextText: string,
): MdBlock[] {
  if (previousText === nextText) return previousBlocks as MdBlock[];
  return parseMarkdown(nextText).map((block, i) => {
    const previous = previousBlocks[i];
    return previous && mdBlocksEqual(previous, block) ? previous : block;
  });
}
