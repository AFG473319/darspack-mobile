import { describe, expect, it } from 'vitest';
import { parseMarkdown } from './markdownParse';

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
