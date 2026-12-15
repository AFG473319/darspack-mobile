import { describe, expect, it } from 'vitest';
import { zipSync, strToU8, deflateSync } from 'fflate';

import {
  OFFICE_PART_SAMPLE_BYTES,
  createBoundedInflater,
  findZipEocd,
  inflateCapped,
  inflateZipEntry,
  officeSampleText,
  parseZipCentralDirectory,
  pdfSampleText,
  pdfStreamText,
  pdfTitle,
} from './contentText';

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

  it('ignores unrelated entries however large they are', () => {
    const zip = zipSync({
      'docProps/core.xml': strToU8('<cp:coreProperties><dc:title>علوم</dc:title></cp:coreProperties>'),
      'word/document.xml': strToU8('<w:document><w:p><w:t>فصل ۲</w:t></w:p></w:document>'),
      'word/media/image1.bin': new Uint8Array(256 * 1024).fill(7),
    });
    const text = officeSampleText(zip, '.docx');
    expect(text.startsWith('علوم')).toBe(true);
    expect(text).toContain('فصل ۲');
  });
});

describe('zip directory parsing', () => {
  it('locates the central directory in the archive tail', () => {
    const zip = zipSync({
      'a.txt': strToU8('hello'),
      'word/document.xml': strToU8('<w/>'),
    });
    const tail = zip.subarray(Math.max(0, zip.length - 66000));
    const eocd = findZipEocd(tail, zip.length - tail.length);
    expect(eocd).not.toBeNull();
    const entries = parseZipCentralDirectory(
      zip.subarray(eocd?.cdOffset ?? 0, (eocd?.cdOffset ?? 0) + (eocd?.cdSize ?? 0)),
    );
    expect(entries.map((e) => e.name).sort()).toEqual(['a.txt', 'word/document.xml']);
  });

  it('returns null for non-zip data', () => {
    expect(findZipEocd(strToU8('not a zip at all........'), 0)).toBeNull();
  });

  it('inflateZipEntry handles stored, deflated, and oversized entries', () => {
    const zip = zipSync({ 'a.txt': strToU8('hello hello hello') });
    const eocd = findZipEocd(zip, 0);
    const entries = parseZipCentralDirectory(
      zip.subarray(eocd?.cdOffset ?? 0, (eocd?.cdOffset ?? 0) + (eocd?.cdSize ?? 0)),
    );
    const info = entries[0];
    expect(info).toBeDefined();
    if (!info) return;
    const compressed = zip.subarray(info.localOffset + 30 + 'a.txt'.length, info.localOffset + 30 + 'a.txt'.length + info.compressedSize);
    const inflated = inflateZipEntry(compressed, info.method, info.uncompressedSize);
    expect(inflated).not.toBeNull();
    if (inflated) expect(new TextDecoder().decode(inflated)).toBe('hello hello hello');
    expect(inflateZipEntry(new Uint8Array(0), 0, 17 * 1024 * 1024)).toBeNull();
    expect(inflateZipEntry(new Uint8Array(0), 99, 0)).toBeNull();
  });

  it('inflateZipEntry honours a smaller output budget', () => {
    const zip = zipSync({ 'a.txt': strToU8('hello hello hello') });
    const eocd = findZipEocd(zip, 0);
    const info = parseZipCentralDirectory(
      zip.subarray(eocd?.cdOffset ?? 0, (eocd?.cdOffset ?? 0) + (eocd?.cdSize ?? 0)),
    )[0];
    expect(info).toBeDefined();
    if (!info) return;
    const start = info.localOffset + 30 + 'a.txt'.length;
    const compressed = zip.subarray(start, start + info.compressedSize);
    expect(inflateZipEntry(compressed, info.method, info.uncompressedSize, 4)).toBeNull();
    expect(inflateZipEntry(compressed, info.method, info.uncompressedSize, 17)).not.toBeNull();
    expect(inflateZipEntry(strToU8('hello'), 0, 5, 4)).toBeNull();
    expect(inflateZipEntry(strToU8('hell'), 0, 4, 4)).toEqual(strToU8('hell'));
  });

  it('parses the central-directory CRC-32', () => {
    const zip = zipSync({ 'a.txt': strToU8('hello') }, { level: 0 });
    const eocd = findZipEocd(zip, 0);
    const info = parseZipCentralDirectory(
      zip.subarray(eocd?.cdOffset ?? 0, (eocd?.cdOffset ?? 0) + (eocd?.cdSize ?? 0)),
    )[0];
    // CRC-32 of "hello" is 0x3610A686.
    expect(info?.crc32).toBe(0x3610a686);
  });
});

describe('createBoundedInflater', () => {
  it('yields output across slices and reports the total', () => {
    const data = strToU8('hello hello hello '.repeat(50));
    const compressed = deflateSync(data);
    const inflater = createBoundedInflater(data.length);
    const out: Uint8Array[] = [];
    for (let i = 0; i < compressed.length; i += 7) {
      out.push(...inflater.push(compressed.subarray(i, i + 7), i + 7 >= compressed.length));
    }
    expect(inflater.exceeded).toBe(false);
    expect(inflater.failed).toBe(false);
    expect(inflater.outputBytes).toBe(data.length);
    const joined = new Uint8Array(data.length);
    let pos = 0;
    for (const chunk of out) {
      joined.set(chunk, pos);
      pos += chunk.length;
    }
    expect(joined).toEqual(data);
  });

  it('truncates at the budget, flags exceeded, and stops producing', () => {
    const data = strToU8('x'.repeat(10_000));
    const compressed = deflateSync(data);
    const inflater = createBoundedInflater(100);
    const out = inflater.push(compressed, true);
    expect(inflater.exceeded).toBe(true);
    expect(inflater.outputBytes).toBe(100);
    expect(out.reduce((sum, c) => sum + c.length, 0)).toBe(100);
    expect(inflater.push(compressed, true)).toEqual([]);
  });

  it('allows output exactly at the budget', () => {
    const data = strToU8('boundary'.repeat(20));
    const inflater = createBoundedInflater(data.length);
    const out = inflater.push(deflateSync(data), true);
    expect(inflater.exceeded).toBe(false);
    expect(inflater.outputBytes).toBe(data.length);
    expect(out.reduce((sum, c) => sum + c.length, 0)).toBe(data.length);
  });

  it('flags invalid input as failed', () => {
    const inflater = createBoundedInflater(1024);
    inflater.push(new Uint8Array([0xff, 0xff, 0xff]), true);
    expect(inflater.failed).toBe(true);
    expect(inflater.exceeded).toBe(false);
  });

  it('rejects an invalid budget up front', () => {
    const inflater = createBoundedInflater(-1);
    expect(inflater.exceeded).toBe(true);
    expect(inflater.push(new Uint8Array([1]), true)).toEqual([]);
  });

  it('exports the office sample size', () => {
    expect(OFFICE_PART_SAMPLE_BYTES).toBe(512 * 1024);
  });
});

describe('inflateCapped', () => {
  it('round-trips within budget and refuses output over budget', () => {
    const data = strToU8('hello hello hello '.repeat(200));
    const compressed = deflateSync(data);
    expect(inflateCapped(compressed, data.length)).toEqual(data);
    expect(inflateCapped(compressed, data.length - 1)).toBeNull();
    expect(inflateCapped(compressed, 0)).toBeNull();
  });

  it('handles empty output and invalid input', () => {
    expect(inflateCapped(deflateSync(new Uint8Array(0)), 0)).toEqual(new Uint8Array(0));
    expect(inflateCapped(new Uint8Array([0xff, 0xff, 0xff, 0xff]), 1024)).toBeNull();
  });
});

describe('pdfStreamText bounds', () => {
  it('reads small content streams', () => {
    const bytes = latin1Bytes('%PDF\n1 0 obj <<>> stream\nBT (math chapter 3) Tj ET\nendstream');
    expect(pdfStreamText(bytes)).toContain('math chapter 3');
  });

  it('skips oversized streams instead of inflating them', () => {
    const pad = 'x'.repeat(600 * 1024);
    const bytes = latin1Bytes(`%PDF\n1 0 obj <<>> stream\n${pad} (سلام) Tj\nendstream`);
    expect(pdfStreamText(bytes)).toBe('');
  });

  it('reads a small deflated stream', () => {
    const compressed = deflateSync(strToU8('BT (deflated math) Tj ET'));
    const head = latin1Bytes('%PDF\n1 0 obj <<>> stream\n');
    const tail = latin1Bytes('\nendstream');
    const bytes = new Uint8Array(head.length + compressed.length + tail.length);
    bytes.set(head, 0);
    bytes.set(compressed, head.length);
    bytes.set(tail, head.length + compressed.length);
    expect(pdfStreamText(bytes)).toContain('deflated math');
  });

  it('skips a stream whose inflated size exceeds the total budget', () => {
    // Small on disk (highly repetitive), over 8 MiB inflated: the
    // capped inflate must refuse it rather than scan the output.
    const unit = '(bomb text) Tj ';
    const body = unit.repeat(Math.ceil((9 * 1024 * 1024) / unit.length));
    const compressed = deflateSync(strToU8(body));
    expect(compressed.length).toBeLessThan(512 * 1024);
    const head = latin1Bytes('%PDF\n1 0 obj <<>> stream\n');
    const tail = latin1Bytes('\nendstream');
    const bytes = new Uint8Array(head.length + compressed.length + tail.length);
    bytes.set(head, 0);
    bytes.set(compressed, head.length);
    bytes.set(tail, head.length + compressed.length);
    expect(pdfStreamText(bytes)).toBe('');
  });
});
