import { describe, expect, it } from 'vitest';
import { alignFor, isRtlText, ltr, ltrRun } from './bidi';

describe('isRtlText / alignFor', () => {
  it('detects Persian-first text as RTL', () => {
    expect(isRtlText('کدام فایل‌ها درس ندارند؟')).toBe(true);
    expect(alignFor('کدام فایل‌ها درس ندارند؟')).toBe('right');
  });

  it('detects Latin-first text as LTR', () => {
    expect(isRtlText('The Colony by Richard Evans.pdf')).toBe(false);
    expect(alignFor('The Colony by Richard Evans.pdf')).toBe('left');
  });

  it('defaults digits/punctuation-only text to RTL', () => {
    expect(isRtlText('۱۲۳')).toBe(true);
  });
});

describe('ltr', () => {
  it('wraps a run in directional isolates', () => {
    expect(ltr('file-name.pdf')).toBe('\u2066file-name.pdf\u2069');
  });
});

describe('ltrRun', () => {
  it('isolates a Latin file name embedded in a Persian line', () => {
    expect(ltrRun('گزارش final.pdf')).toBe('\u2066گزارش final.pdf\u2069');
  });

  it('isolates a digit-led address', () => {
    expect(ltrRun('192.168.1.20:8765')).toBe('\u2066192.168.1.20:8765\u2069');
  });

  it('leaves a pure Persian run unchanged', () => {
    expect(ltrRun('جزوهٔ ریاضی')).toBe('جزوهٔ ریاضی');
    expect(ltrRun('')).toBe('');
  });
});
