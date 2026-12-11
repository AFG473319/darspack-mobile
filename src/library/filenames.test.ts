import { describe, expect, it } from 'vitest';

import {
  baseName,
  ensureExtension,
  extensionOf,
  mimeTypeOf,
  sanitizeFileName,
  stemOf,
  storedNameFor,
} from './filenames';

describe('sanitizeFileName', () => {
  it('keeps a normal Persian name intact', () => {
    expect(sanitizeFileName('جزوه ریاضی ـ فصل ۲.pdf')).toBe('جزوه ریاضی ـ فصل ۲.pdf');
  });

  it('strips path separators and forbidden characters', () => {
    expect(sanitizeFileName('/storage/emulated/0/a:b*c?.pdf')).toBe('a-b-c-.pdf');
    expect(sanitizeFileName('C:\\Users\\x\\file.pdf')).toBe('file.pdf');
  });

  it('collapses whitespace and trims stray dots', () => {
    expect(sanitizeFileName('  جزوه   ریاضی .pdf  ')).toBe('جزوه ریاضی .pdf');
  });

  it('falls back to a generic name when nothing usable remains', () => {
    expect(sanitizeFileName('///')).toBe('فایل');
    expect(sanitizeFileName('...')).toBe('فایل');
  });

  it('caps very long names while keeping the extension', () => {
    const long = `${'ط'.repeat(300)}.pdf`;
    const clean = sanitizeFileName(long);
    expect(clean.length).toBeLessThanOrEqual(140);
    expect(clean.endsWith('.pdf')).toBe(true);
  });
});

describe('storedNameFor / stemOf / extensionOf / baseName', () => {
  it('stored name is prefixed with the record id', () => {
    expect(storedNameFor(7, 'a/b.pdf')).toBe('7-b.pdf');
  });

  it('stem drops only the last extension', () => {
    expect(stemOf('جزوه ریاضی.pdf')).toBe('جزوه ریاضی');
    expect(stemOf('archive.tar.gz')).toBe('archive.tar');
    expect(stemOf('noext')).toBe('noext');
  });

  it('extension is lowercased and includes the dot', () => {
    expect(extensionOf('Photo.JPG')).toBe('.jpg');
    expect(extensionOf('noext')).toBe('');
  });

  it('baseName takes the last component', () => {
    expect(baseName('/a/b/c.pdf')).toBe('c.pdf');
    expect(baseName('content://media/external/file/123')).toBe('123');
  });

  it('mimeTypeOf maps common extensions and misses unknown ones', () => {
    expect(mimeTypeOf('جزوه.PDF')).toBe('application/pdf');
    expect(mimeTypeOf('photo.jpg')).toBe('image/jpeg');
    expect(mimeTypeOf('sheet.xlsx')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(mimeTypeOf('video.mp4')).toBe('video/mp4');
    expect(mimeTypeOf('notes.txt')).toBe('text/plain');
    expect(mimeTypeOf('archive.weirdext')).toBe('');
    expect(mimeTypeOf('noext')).toBe('');
  });

  it('ensureExtension appends a missing extension only', () => {
    expect(ensureExtension('جزوه', '.pdf')).toBe('جزوه.pdf');
    expect(ensureExtension('جزوه', 'pdf')).toBe('جزوه.pdf');
    expect(ensureExtension('جزوه.pdf', '.docx')).toBe('جزوه.pdf');
    expect(ensureExtension('جزوه', '')).toBe('جزوه');
  });
});
