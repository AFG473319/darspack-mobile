import { describe, expect, it } from 'vitest';
import { zipSync, strToU8, deflateSync } from 'fflate';

import { crc32 } from './backup';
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

/** Minimal stored-method ZIP builder that allows duplicate entry names. */
function storedZip(entries: Array<[string, Uint8Array]>): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const local = new Uint8Array(30);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    parts.push(local, nameBytes, data);

    const central = new Uint8Array(46);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cdOffset = offset;
  const cdSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);
  const all = [...parts, ...centrals, eocd];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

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

describe('bounded scans on adversarial input', () => {
  it('collects Tj text before TJ array text, each once', () => {
    const bytes = latin1Bytes('%PDF\n1 0 obj <<>> stream\nBT [(Hello) 10 (World)] TJ (single) Tj ET\nendstream');
    expect(pdfStreamText(bytes)).toBe('single Hello World');
  });

  it('ignores repeated stream keywords with no endstream', () => {
    const bytes = latin1Bytes(`%PDF\n${'stream\n'.repeat(20000)}`);
    expect(pdfStreamText(bytes)).toBe('');
  });

  it('ignores opening parens that never close or never draw', () => {
    const noClose = latin1Bytes(`%PDF\nstream\n${'('.repeat(100000)}\nendstream`);
    expect(pdfStreamText(noClose)).toBe('');
    const neverDraws = latin1Bytes(`%PDF\nstream\n${'(abc) '.repeat(20000)}\nendstream`);
    expect(pdfStreamText(neverDraws)).toBe('');
  });

  it('keeps escaped parens inside the drawn text', () => {
    const bytes = latin1Bytes('%PDF\nstream\nBT (a \\(b\\) c) Tj ET\nendstream');
    const text = pdfStreamText(bytes);
    expect(text).toContain('b');
    expect(text).toContain('c');
  });

  it('falls back to a literal title after an unterminated hex run', () => {
    const bytes = latin1Bytes(`<< /Title <${'a'.repeat(100000)} >> << /Title (RealTitle) >>`);
    expect(pdfTitle(bytes)).toBe('RealTitle');
  });

  it('first duplicate Office part wins and later duplicates are not read', () => {
    const enc = new TextEncoder();
    const zip = storedZip([
      ['docProps/core.xml', enc.encode('<cp:coreProperties><dc:title>First</dc:title></cp:coreProperties>')],
      ['docProps/core.xml', enc.encode('<cp:coreProperties><dc:title>Second</dc:title></cp:coreProperties>')],
      ['word/document.xml', enc.encode('<w:document><w:p><w:t>Body</w:t></w:p></w:document>')],
      ['word/document.xml', enc.encode('<w:document><w:p><w:t>Other</w:t></w:p></w:document>')],
    ]);
    const text = officeSampleText(zip, '.docx');
    expect(text.startsWith('First')).toBe(true);
    expect(text).toContain('Body');
    expect(text).not.toContain('Second');
    expect(text).not.toContain('Other');
  });

  it('queues bounded inflater pieces for large output', () => {
    const data = strToU8('x'.repeat(600000));
    const inflater = createBoundedInflater(data.length);
    const out = inflater.push(deflateSync(data), true);
    expect(inflater.exceeded).toBe(false);
    expect(out.length).toBeGreaterThan(1);
    for (const piece of out) expect(piece.length).toBeLessThanOrEqual(256 * 1024);
    expect(out.reduce((sum, c) => sum + c.length, 0)).toBe(data.length);
  });

  it('strict central-directory parsing rejects a truncated directory', () => {
    const zip = zipSync({ 'a.txt': strToU8('hello'), 'b.txt': strToU8('world') });
    const eocd = findZipEocd(zip, 0);
    expect(eocd).not.toBeNull();
    if (!eocd) return;
    expect(eocd.eocdOffset).toBe(zip.length - 22);
    expect(eocd.commentLength).toBe(0);
    const cd = zip.subarray(eocd.cdOffset, eocd.cdOffset + eocd.cdSize);
    expect(parseZipCentralDirectory(cd, { strict: true })).toHaveLength(2);
    const truncated = cd.subarray(0, 60);
    expect(() => parseZipCentralDirectory(truncated, { strict: true })).toThrow();
    expect(parseZipCentralDirectory(truncated)).toHaveLength(1);
  });

  it('bounds-checks a truncated Zip64 extra field instead of reading past it', () => {
    const name = strToU8('a.txt');
    // Zip64 header declares 12 bytes of payload but carries only 4.
    const extra = new Uint8Array([0x01, 0x00, 0x0c, 0x00, 0x04, 0x00, 0x00, 0x00]);
    const cd = new Uint8Array(46 + name.length + extra.length);
    const view = new DataView(cd.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint32(24, 0xffffffff, true);
    view.setUint16(28, name.length, true);
    view.setUint16(30, extra.length, true);
    cd.set(name, 46);
    cd.set(extra, 46 + name.length);
    expect(() => parseZipCentralDirectory(cd, { strict: true })).toThrow();
    expect(parseZipCentralDirectory(cd)).toHaveLength(1);
  });
});
