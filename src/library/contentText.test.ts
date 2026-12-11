import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';

import { officeSampleText, pdfSampleText, pdfTitle } from './contentText';

function latin1Bytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

function utf16BeHex(text: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i += 1) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0');
  }
  return hex;
}

describe('pdfTitle', () => {
  it('reads a literal /Title with escapes', () => {
    expect(pdfTitle(latin1Bytes('<< /Title (Math Notes \\(ch 3\\)) >>'))).toBe('Math Notes (ch 3)');
  });

  it('reads a UTF-16BE hex /Title', () => {
    const hexed = utf16BeHex('جزوه ریاضی');
    expect(pdfTitle(latin1Bytes(`<< /Title <${hexed}> >>`))).toBe('جزوه ریاضی');
  });

  it('returns empty when there is no title', () => {
    expect(pdfTitle(latin1Bytes('%PDF-1.4 no info'))).toBe('');
  });
});

describe('pdfSampleText', () => {
  it('puts the /Title first', () => {
    const hexed = utf16BeHex('جزوه ریاضی فصل 3');
    const bytes = latin1Bytes(`%PDF-1.4\n1 0 obj << /Title <${hexed}> >> endobj\n`);
    expect(pdfSampleText(bytes).startsWith('جزوه ریاضی فصل 3')).toBe(true);
  });
});

describe('officeSampleText', () => {
  it('reads docx title and body', () => {
    const zip = zipSync({
      'docProps/core.xml': strToU8('<cp:coreProperties><dc:title>جزوه ریاضی</dc:title></cp:coreProperties>'),
      'word/document.xml': strToU8('<w:document><w:body><w:p><w:r><w:t>مرور فصل 3 و تمرین فصل 3</w:t></w:r></w:p></w:body></w:document>'),
    });
    const text = officeSampleText(zip, '.docx');
    expect(text.startsWith('جزوه ریاضی')).toBe(true);
    expect(text).toContain('فصل 3');
  });

  it('returns empty for a broken zip', () => {
    expect(officeSampleText(strToU8('PK\x03\x04 not really a zip'), '.docx')).toBe('');
  });

  it('returns empty when the expected parts are missing', () => {
    const zip = zipSync({ 'other.xml': strToU8('<x/>') });
    expect(officeSampleText(zip, '.pptx')).toBe('');
  });
});
