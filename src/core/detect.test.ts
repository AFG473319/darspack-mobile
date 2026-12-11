import { describe, expect, it } from 'vitest';

import { confidenceBand, detectFromText } from './detect';

describe('detectFromText — subject', () => {
  it('finds the subject in the text (title zone scores highest)', () => {
    const out = detectFromText('جزوه ریاضی فصل ۳ — تابع و معادله', 'سند اسکن');
    expect(out.subject).toBe('ریاضی');
    expect(out.source).toBe('content');
    expect(out.fieldConfidence.subject).toBeGreaterThanOrEqual(0.75);
  });

  it('filename-only subject evidence stays below the floor (dropped)', () => {
    // Name-only subject score is 0.35 < MIN_SCORE 0.40, so detection
    // emits no subject; the form's filename suggestion still pre-fills.
    // The kind from the filename (0.45) does pass.
    const out = detectFromText('متن عمومی بدون نام درس مشخص در اینجا و طولانی‌تر', 'جزوه ریاضی نهم');
    expect(out.subject).toBeNull();
    expect(out.kind).toBe('جزوه');
    expect(out.source).toBe('filename');
  });

  it('adds text and filename evidence together', () => {
    const out = detectFromText('ریاضی دهم — خلاصه فصل یک', 'جزوه ریاضی دهم');
    expect(out.subject).toBe('ریاضی');
    expect((out.fieldConfidence.subject ?? 0) > 0.75).toBe(true);
  });

  it('drops the subject on a tie (ambiguous)', () => {
    // Both subjects appear once, neither in the title advantage zone and
    // neither in the filename: equal scores -> tie -> dropped.
    const filler = 'این یک متن طولانی برای پر کردن ابتدای نمونه است و هیچ نام درسی ندارد. ';
    const out = detectFromText(`${filler}در پایان به ریاضی و فارسی اشاره شده است.`, 'یادداشت');
    expect(out.subject).toBeNull();
    expect(out.ambiguous).toContain('subject');
  });

  it('does not match a subject inside a longer word', () => {
    const out = detectFromText('این هنرمند معروف در یک متن طولانی درباره هنر صحبت می‌کند و بس.', 'یادداشت');
    // «هنر» inside «هنرمند» must not count; standalone «هنر» later in the
    // same sentence does count once.
    expect(out.subject).toBe('هنر');
  });

  it('ignores samples with too few letters', () => {
    const out = detectFromText('ریاضی', 'یادداشت');
    expect(out.subject).toBeNull();
    expect(out.source).toBe('none');
  });

  it('returns all-null for unrelated content', () => {
    const out = detectFromText('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod', 'IMG_1234');
    expect(out.subject).toBeNull();
    expect(out.chapter).toBeNull();
    expect(out.kind).toBeNull();
    expect(out.source).toBe('none');
  });
});

describe('detectFromText — chapter / lesson / kind', () => {
  it('reads فصل from the text with word numbers', () => {
    const out = detectFromText('خلاصه فصل سه ریاضی — تابع نمایی و لگاریتم', 'درسنامه');
    expect(out.chapter).toBe(3);
    expect(out.fieldConfidence.chapter).toBe(0.75);
  });

  it('reads درس number from the text', () => {
    const out = detectFromText('درس ۵ فارسی — آرایه‌های ادبی در این درس بررسی می‌شود', 'جزوه');
    expect(out.lesson).toBe(5);
  });

  it('falls back to filename numbers', () => {
    const out = detectFromText('متنی عمومی و طولانی درباره موضوعات گوناگون مدرسه و کلاس', 'نمونه سوال فصل ۷');
    expect(out.chapter).toBe(7);
    expect(out.fieldConfidence.chapter).toBe(0.5);
  });

  it('kind from text beats kind from filename', () => {
    const out = detectFromText('این یک کاربرگ تمرینی برای کلاس است و شامل تمرین‌های دوره‌ای می‌شود', 'جزوه ریاضی');
    expect(out.kind).toBe('کاربرگ');
    expect(out.fieldConfidence.kind).toBe(0.65);
  });

  it('kind from filename when text has none', () => {
    const out = detectFromText('متن عمومی و طولانی بدون هیچ نشانه نوع فایل در آن', 'نمونه سوال ریاضی دهم');
    expect(out.kind).toBe('نمونه\u200Cسوال');
    expect(out.fieldConfidence.kind).toBe(0.45);
  });
});

describe('majority chapter/lesson (shared parser)', () => {
  it('the repeated body number beats a table of contents', () => {
    const toc = 'فهرست فصل 1 فصل 2 فصل 3 فصل 4 ریاضی ';
    const body = 'در فصل 3 ریاضی و تمرین فصل 3 و جمع بندی فصل 3';
    expect(detectFromText(toc + body, 'x').chapter).toBe(3);
  });

  it('tie: the filename number wins when it is among the tied ones', () => {
    expect(detectFromText('ریاضی فصل 4 و فصل 5 مرور', 'ریاضی فصل 5').chapter).toBe(5);
  });

  it('each named once, no hint: earliest wins', () => {
    expect(detectFromText('ریاضی فصل 4 و فصل 5 مرور', 'x').chapter).toBe(4);
  });

  it('shared parser: فصل دوازده is 12, فصل 123 is nothing, فصلنامه never matches', () => {
    expect(detectFromText('مرور فصل دوازده در این متن طولانی توضیح داده شده است', 'x').chapter).toBe(12);
    // filename evidence goes through the same parser
    expect(detectFromText('متن عمومی و طولانی بدون هیچ عدد مشخصی در اینجا', 'جزوه فصل 123').chapter).toBeNull();
    expect(detectFromText('متن عمومی و طولانی بدون هیچ عدد مشخصی در اینجا', 'جزوه فصلنامه 3').chapter).toBeNull();
  });
});

describe('confidenceBand', () => {
  it('maps scores to bands', () => {
    expect(confidenceBand(0.9)).toBe('high');
    expect(confidenceBand(0.75)).toBe('high');
    expect(confidenceBand(0.6)).toBe('medium');
    expect(confidenceBand(0.45)).toBe('low');
    expect(confidenceBand(0.2)).toBe('none');
  });
});
