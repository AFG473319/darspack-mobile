import { describe, expect, it } from 'vitest';

import {
  MAX_FILE_NAME_BYTES,
  MAX_STORED_NAME_BYTES,
  baseName,
  ensureExtension,
  exportFileName,
  extensionOf,
  isOpaqueFileName,
  mimeTypeOf,
  nameFromUri,
  originalNameOfRecord,
  pickedFileName,
  recordNameFrom,
  recoveredOriginalName,
  sanitizeFileName,
  shareIntakeName,
  stemOf,
  stripNameControls,
  storedNameFor,
  uniqueBackupFileName,
  uniqueExportName,
  utf8ByteLength,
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

  it('counts UTF-8 bytes per code point', () => {
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('ط')).toBe(2);
    expect(utf8ByteLength('\u200C')).toBe(3);
    expect(utf8ByteLength('😀')).toBe(4);
    expect(utf8ByteLength('')).toBe(0);
  });

  it('keeps long Persian names within the 255-byte limit', () => {
    const clean = sanitizeFileName(`${'ط'.repeat(300)}.pdf`);
    expect(new TextEncoder().encode(clean).length).toBeLessThanOrEqual(255);
    expect(clean.endsWith('.pdf')).toBe(true);
    // Truncation lands on a character boundary: no partial character.
    expect(clean.slice(0, -4)).toBe('ط'.repeat(clean.slice(0, -4).length));
  });

  it('keeps long ASCII names within the byte limit too', () => {
    const clean = sanitizeFileName(`${'a'.repeat(400)}.txt`);
    expect(new TextEncoder().encode(clean).length).toBeLessThanOrEqual(255);
    expect(clean.endsWith('.txt')).toBe(true);
  });
});

describe('storedNameFor / stemOf / extensionOf / baseName', () => {
  it('stored name is prefixed with the record id', () => {
    expect(storedNameFor(7, 'a/b.pdf')).toBe('7-b.pdf');
  });

  it('stored name stays within 255 UTF-8 bytes including the id prefix', () => {
    const stored = storedNameFor(123456789, `${'جزوهٔ ریاضی ـ '.repeat(40)}.pdf`);
    expect(new TextEncoder().encode(stored).length).toBeLessThanOrEqual(255);
    expect(stored.startsWith('123456789-')).toBe(true);
    expect(stored.endsWith('.pdf')).toBe(true);
  });

  it('stored name for a long Persian name keeps the extension and whole characters', () => {
    const stored = storedNameFor(42, `${'ط'.repeat(300)}.docx`);
    expect(new TextEncoder().encode(stored).length).toBeLessThanOrEqual(255);
    expect(stored.startsWith('42-')).toBe(true);
    expect(stored.endsWith('.docx')).toBe(true);
    expect(stored.slice(3, -5)).toBe('ط'.repeat(stored.slice(3, -5).length));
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

describe('names with spaces, dots, parentheses and ZWNJ survive intact', () => {
  const tricky = [
    'جزوه ریاضی (فصل ۱).pdf',
    'نمونه\u200Cسوال.نهایی.۲.pdf',
    'کاربرگ علوم (کپی) (۲).tar.pdf',
    'یادداشت‌های کلاسی.pdf',
  ];

  it('baseName keeps them untouched', () => {
    for (const name of tricky) {
      expect(baseName(name)).toBe(name);
      expect(baseName(`/storage/emulated/0/${name}`)).toBe(name);
    }
  });

  it('recordNameFrom keeps them untouched', () => {
    for (const name of tricky) {
      expect(recordNameFrom(name)).toBe(name);
    }
    expect(recordNameFrom('///')).toBe('فایل');
  });
});

describe('nameFromUri / isOpaqueFileName', () => {
  it('percent-decodes the last URI segment', () => {
    const uri = `file:///storage/emulated/0/Download/${encodeURIComponent('جزوه ریاضی (۱).pdf')}`;
    expect(nameFromUri(uri)).toBe('جزوه ریاضی (۱).pdf');
  });

  it('decodes SAF document URIs that encode the whole path', () => {
    const uri =
      'content://com.android.externalstorage.documents/tree/primary%3ADownload/document/' +
      `primary%3ADownload%2F${encodeURIComponent('نمونه\u200Cسوال.pdf')}`;
    expect(nameFromUri(uri)).toBe('نمونه\u200Cسوال.pdf');
  });

  it('marks bare media-store ids as opaque', () => {
    expect(isOpaqueFileName('12345')).toBe(true);
    expect(isOpaqueFileName('')).toBe(true);
    expect(isOpaqueFileName('جزوه.pdf')).toBe(false);
    expect(isOpaqueFileName('۱۲۳')).toBe(false);
  });
});

describe('pickedFileName (device import)', () => {
  it('prefers the picker display name over the URI', () => {
    expect(pickedFileName('جزوه ریاضی (۱).pdf', 'content://media/external/file/123')).toBe(
      'جزوه ریاضی (۱).pdf',
    );
  });

  it('falls back to the decoded URI name when the picker has none', () => {
    const uri = `file:///storage/emulated/0/Download/${encodeURIComponent('جزوه.نهایی (۲).pdf')}`;
    expect(pickedFileName(null, uri)).toBe('جزوه.نهایی (۲).pdf');
    expect(pickedFileName(undefined, uri)).toBe('جزوه.نهایی (۲).pdf');
  });

  it('never turns a bare media-store id into a record name', () => {
    expect(pickedFileName('12345', 'content://media/external/file/12345')).toBe('فایل');
    expect(pickedFileName(null, 'content://media/external/file/12345')).toBe('فایل');
  });

  it('uses the URI name when the display name is only an opaque id', () => {
    const uri = `file:///Download/${encodeURIComponent('کاربرگ علوم.pdf')}`;
    expect(pickedFileName('12345', uri)).toBe('کاربرگ علوم.pdf');
  });
});

describe('shareIntakeName (shared-to-app import)', () => {
  it('keeps the payload original name, even when it matches the URI basename', () => {
    expect(shareIntakeName('جزوه ریاضی.pdf', 'file:///shared/جزوه ریاضی.pdf', '.pdf', 0)).toBe(
      'جزوه ریاضی.pdf',
    );
  });

  it('reduces a payload name with a path to its file name', () => {
    expect(shareIntakeName('/shared/نمونه\u200Cسوال (۲).pdf', 'content://x/9', '.pdf', 1)).toBe(
      'نمونه\u200Cسوال (۲).pdf',
    );
  });

  it('derives the name from the URI when the payload has none', () => {
    const uri = `content://provider/files/${encodeURIComponent('کاربرگ (علوم).pdf')}`;
    expect(shareIntakeName(null, uri, '.pdf', 0)).toBe('کاربرگ (علوم).pdf');
  });

  it('uses the generic shared name only when no usable name exists', () => {
    expect(shareIntakeName(null, 'content://media/external/file/123', '.pdf', 2)).toBe(
      'فایل اشتراکی 3.pdf',
    );
    expect(shareIntakeName('', 'content://media/external/file/123', '', 0)).toBe('فایل اشتراکی 1');
  });
});

describe('originalNameOfRecord / recoveredOriginalName / exportFileName', () => {
  it('original name wins over the display rename', () => {
    expect(
      originalNameOfRecord({ name: 'نام نمایشی.pdf', originalName: 'جزوه.اصلی (۱).pdf' }),
    ).toBe('جزوه.اصلی (۱).pdf');
    expect(originalNameOfRecord({ name: 'نام نمایشی.pdf', originalName: '   ' })).toBe(
      'نام نمایشی.pdf',
    );
    expect(originalNameOfRecord({ name: 'نام نمایشی.pdf' })).toBe('نام نمایشی.pdf');
  });

  it('recovers the original name from `<id>-<original>` stored names', () => {
    expect(recoveredOriginalName(12, '12-جزوه ریاضی.pdf', 'x.pdf')).toBe('جزوه ریاضی.pdf');
    expect(recoveredOriginalName(12, '12-file', 'نام.pdf')).toBe('نام.pdf');
    expect(recoveredOriginalName(12, 'other.pdf', 'نام.pdf')).toBe('نام.pdf');
    expect(recoveredOriginalName(12, null, 'نام.pdf')).toBe('نام.pdf');
  });

  it('export name is the original name, never the stored name', () => {
    expect(
      exportFileName({
        name: 'نام نمایشی.pdf',
        originalName: 'جزوه.فصل۲ (نهایی).pdf',
        storedName: '7-جزوه.فصل۲ (نهایی).pdf',
      }),
    ).toBe('جزوه.فصل۲ (نهایی).pdf');
    expect(
      exportFileName({ name: 'جزوه ریاضی.pdf', storedName: '7-file.pdf' }),
    ).toBe('جزوه ریاضی.pdf');
  });

  it('uniqueExportName keeps a free name unchanged', () => {
    expect(uniqueExportName('جزوه ریاضی.pdf', () => false)).toBe('جزوه ریاضی.pdf');
  });

  it('uniqueExportName inserts (2), (3), … before the extension', () => {
    const taken = new Set(['جزوه.pdf', 'جزوه (2).pdf']);
    expect(uniqueExportName('جزوه.pdf', (candidate) => taken.has(candidate))).toBe('جزوه (3).pdf');
    expect(uniqueExportName('archive.tar.gz', (c) => c === 'archive.tar.gz')).toBe('archive.tar (2).gz');
  });

  it('uniqueExportName appends the suffix when there is no extension', () => {
    expect(uniqueExportName('یادداشت', (c) => c === 'یادداشت')).toBe('یادداشت (2)');
    expect(uniqueExportName('.pdf', (c) => c === '.pdf')).toBe('.pdf (2)');
  });

  it('export name recovers a missing extension from the stored name', () => {
    expect(
      exportFileName({ name: 'نام نمایشی', originalName: 'جزوه', storedName: '7-جزوه.pdf' }),
    ).toBe('جزوه.pdf');
  });
});

describe('uniqueBackupFileName', () => {
  const at = new Date(Date.UTC(2026, 11, 15, 14, 30, 22));

  it('stamps the name with the export date and time', () => {
    expect(uniqueBackupFileName(at)).toBe('darspack-backup-2026-12-15-143022.zip');
  });

  it('differs between two exports made in the same second when a token is given', () => {
    expect(uniqueBackupFileName(at, { uniqueToken: 'a1b2c3' })).toBe(
      'darspack-backup-2026-12-15-143022-a1b2c3.zip',
    );
    expect(uniqueBackupFileName(at, { uniqueToken: 'x9' })).not.toBe(
      uniqueBackupFileName(at, { uniqueToken: 'a1b2c3' }),
    );
  });

  it('drops unusable token characters and caps the token length', () => {
    expect(uniqueBackupFileName(at, { uniqueToken: ' ../a b!' })).toBe(
      'darspack-backup-2026-12-15-143022-ab.zip',
    );
    expect(uniqueBackupFileName(at, { uniqueToken: '12345678901234567890' })).toBe(
      'darspack-backup-2026-12-15-143022-1234567890123456.zip',
    );
    expect(uniqueBackupFileName(at, { uniqueToken: '///' })).toBe(
      'darspack-backup-2026-12-15-143022.zip',
    );
  });

  it('suffixes the name when the destination already carries it', () => {
    const taken = new Set([
      'darspack-backup-2026-12-15-143022.zip',
      'darspack-backup-2026-12-15-143022 (2).zip',
    ]);
    expect(uniqueBackupFileName(at, { taken })).toBe('darspack-backup-2026-12-15-143022 (3).zip');
    expect(uniqueBackupFileName(at, { taken: [], uniqueToken: 'zz' })).toBe(
      'darspack-backup-2026-12-15-143022-zz.zip',
    );
  });

  it('falls back to the plain stem for an invalid date', () => {
    expect(uniqueBackupFileName(new Date(Number.NaN))).toBe('darspack-backup.zip');
    expect(uniqueBackupFileName(new Date(Number.NaN), { taken: ['darspack-backup.zip'] })).toBe(
      'darspack-backup (2).zip',
    );
  });
});

describe('intake name controls and length caps', () => {
  const controls = '\u0001\u001F\u007F\u0085\u061C\u200E\u200F\u202A\u202E\u2066\u2069\uFEFF';

  it('strips C0/C1 and bidi controls at intake but keeps ZWNJ', () => {
    expect(stripNameControls(`a${controls}b`)).toBe('ab');
    expect(recordNameFrom(`جزوه${controls} ریاضی.pdf`)).toBe('جزوه ریاضی.pdf');
    expect(recordNameFrom('نمونه‌­سوال.pdf')).toBe('نمونه‌­سوال.pdf');
    expect(baseName(`x${controls}y.pdf`)).toBe('xy.pdf');
    expect(pickedFileName(`ن${controls}ام.pdf`, 'content://x/1')).toBe('نام.pdf');
    expect(sanitizeFileName(`a${controls}b.pdf`)).not.toContain('\u202E');
  });

  it('caps the record name at the file name byte limit, extension kept', () => {
    const clean = recordNameFrom(`${'ط'.repeat(400)}.pdf`);
    expect(new TextEncoder().encode(clean).length).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES);
    expect(clean.endsWith('.pdf')).toBe(true);
    expect(recordNameFrom(`${controls}`)).toBe('فایل');
  });

  it('stored names leave headroom for the partial-copy sibling', () => {
    expect(MAX_STORED_NAME_BYTES).toBe(MAX_FILE_NAME_BYTES - 35);
    const stored = storedNameFor(42, `${'ط'.repeat(300)}.docx`);
    const bytes = new TextEncoder().encode(stored).length;
    expect(bytes).toBeLessThanOrEqual(MAX_STORED_NAME_BYTES);
    expect(bytes + 35).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES);
  });

  it('uniqueExportName byte-caps the suffixed candidate', () => {
    const taken = `${'a'.repeat(250)}.pdf`;
    const unique = uniqueExportName(taken, (c) => c === taken);
    expect(new TextEncoder().encode(unique).length).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES);
    expect(unique.endsWith('.pdf')).toBe(true);
    expect(unique).toContain(' (2)');
  });
});
