import { describe, expect, it } from 'vitest';
import { mdBlocksEqual, parseMarkdown, parseMarkdownIncremental } from './markdownParse';

describe('parseMarkdown', () => {
  it('parses headings and paragraphs', () => {
    const blocks = parseMarkdown('# عنوان\n\nمتن ساده\nادامهٔ متن');
    expect(blocks[0]).toEqual({ type: 'heading', level: 1, text: 'عنوان' });
    expect(blocks[1]).toEqual({ type: 'paragraph', text: 'متن ساده ادامهٔ متن' });
  });

  it('parses bullet and numbered lists with continuations', () => {
    const blocks = parseMarkdown('- یک\n- دو\n  ادامهٔ دو\n\n1. اول\n2. دوم');
    expect(blocks[0]).toMatchObject({ type: 'list', ordered: false });
    if (blocks[0].type === 'list') {
      expect(blocks[0].items).toHaveLength(2);
      expect(blocks[0].items[1].text).toContain('ادامهٔ دو');
    }
    expect(blocks[1]).toMatchObject({ type: 'list', ordered: true });
  });

  it('parses fenced code, quotes and rules', () => {
    const blocks = parseMarkdown('```js\nconst x = 1;\n```\n\n> نقل‌قول\n\n---');
    expect(blocks[0]).toEqual({ type: 'code', text: 'const x = 1;' });
    expect(blocks[1]).toEqual({ type: 'quote', text: 'نقل‌قول' });
    expect(blocks[2]).toEqual({ type: 'hr' });
  });

  it('tolerates an unclosed fence while streaming', () => {
    const blocks = parseMarkdown('```\nدر حال نوشتن');
    expect(blocks[0]).toEqual({ type: 'code', text: 'در حال نوشتن' });
  });

  it('empty text yields no blocks', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('\n\n')).toEqual([]);
  });
});

describe('parseMarkdownIncremental', () => {
  it('returns the previous blocks for unchanged text', () => {
    const text = '# عنوان\n\nمتن';
    const previous = parseMarkdown(text);
    const next = parseMarkdownIncremental(text, previous, text);
    expect(next).toHaveLength(previous.length);
    next.forEach((block, i) => expect(block).toBe(previous[i]));
  });

  it('reuses unchanged prefix blocks while the tail grows', () => {
    const first = '# عنوان\n\nمتن اول\nادامه';
    const previous = parseMarkdown(first);
    const grown = `${first}ٔ تازه`;
    const next = parseMarkdownIncremental(first, previous, grown);
    expect(next[0]).toBe(previous[0]);
    expect(next[1]).not.toBe(previous[1]);
    expect(next[1]).toMatchObject({ type: 'paragraph' });
    if (next[1].type === 'paragraph') expect(next[1].text).toContain('تازه');
  });

  it('reuses completed blocks before a growing code fence', () => {
    const first = 'متن\n\n```\nکد یک';
    const previous = parseMarkdown(first);
    const next = parseMarkdownIncremental(first, previous, `${first}\nکد دو`);
    expect(next[0]).toBe(previous[0]);
    expect(next[1]).not.toBe(previous[1]);
    if (next[1].type === 'code') expect(next[1].text).toBe('کد یک\nکد دو');
  });

  it('does not reuse a block whose content changed', () => {
    const first = 'متن اول\n\n- یک\n- دو';
    const previous = parseMarkdown(first);
    const next = parseMarkdownIncremental(first, previous, 'متن دوم\n\n- یک\n- دو');
    expect(next[0]).not.toBe(previous[0]);
    expect(next[1]).toBe(previous[1]);
  });

  it('mdBlocksEqual compares list items by value', () => {
    expect(mdBlocksEqual({ type: 'list', ordered: false, items: [{ text: 'یک', depth: 0 }] }, { type: 'list', ordered: false, items: [{ text: 'یک', depth: 0 }] })).toBe(true);
    expect(mdBlocksEqual({ type: 'list', ordered: false, items: [{ text: 'یک', depth: 0 }] }, { type: 'list', ordered: false, items: [{ text: 'دو', depth: 0 }] })).toBe(false);
    expect(mdBlocksEqual({ type: 'hr' }, { type: 'hr' })).toBe(true);
    expect(mdBlocksEqual({ type: 'paragraph', text: 'x' }, { type: 'quote', text: 'x' })).toBe(false);
  });
});
