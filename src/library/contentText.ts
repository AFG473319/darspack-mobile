/**
 * Minimal PDF text scanning (متن PDF) — port of desktop `core/pdftext.py`.
 *
 * School PDFs exported from Word keep text in FlateDecode content
 * streams as `(text) Tj` / `[(a) 10 (b)] TJ` operators. Scanning those
 * covers the common case without a PDF library. An empty result is
 * normal (scanned page, CID-font glyph ids) and callers fall back to
 * the filename heuristic.
 */
import { Inflate } from 'fflate';

function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

function latin1ToBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i) & 0xff;
  }
  return bytes;
}

/**
 * Tolerant UTF-8 decoding (invalid sequences are skipped, like Python's
 * errors='ignore'). Hand-rolled because TextDecoder availability and
 * legacy-encoding support vary across runtimes.
 */
export function decodeUtf8Lenient(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
      continue;
    }
    let extra = 0;
    let code = 0;
    if ((b0 & 0xe0) === 0xc0) {
      extra = 1;
      code = b0 & 0x1f;
    } else if ((b0 & 0xf0) === 0xe0) {
      extra = 2;
      code = b0 & 0x0f;
    } else if ((b0 & 0xf8) === 0xf0) {
      extra = 3;
      code = b0 & 0x07;
    } else {
      i += 1; // invalid lead byte: skip
      continue;
    }
    let ok = true;
    for (let j = 1; j <= extra; j += 1) {
      const bj = bytes[i + j];
      if (bj === undefined || (bj & 0xc0) !== 0x80) {
        ok = false;
        break;
      }
      code = (code << 6) | (bj & 0x3f);
    }
    if (!ok || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      i += 1;
      continue;
    }
    out += String.fromCodePoint(code);
    i += extra + 1;
  }
  return out;
}

function collectParenTexts(bodyLatin1: string, chunks: string[]): number {
  let added = 0;
  const tjRe = /\((.*?)\)\s*Tj/g;
  let m: RegExpExecArray | null;
  while ((m = tjRe.exec(bodyLatin1)) !== null) {
    const text = decodeUtf8Lenient(latin1ToBytes(m[1] ?? '')).trim();
    if (text) {
      chunks.push(text);
      added += text.length;
    }
  }
  const tjArrayRe = /\[(.*?)\]\s*TJ/g;
  while ((m = tjArrayRe.exec(bodyLatin1)) !== null) {
    const parenRe = /\((.*?)\)/g;
    let inner: RegExpExecArray | null;
    const arrayText = m[1] ?? '';
    while ((inner = parenRe.exec(arrayText)) !== null) {
      const text = decodeUtf8Lenient(latin1ToBytes(inner[1] ?? '')).trim();
      if (text) {
        chunks.push(text);
        added += text.length;
      }
    }
  }
  return added;
}

// Streams larger than this are images/fonts, not page text; inflating
// and scanning them costs seconds and yields nothing. The total cap
// bounds the synchronous work done on the JS thread per file.
const MAX_STREAM_RAW_BYTES = 512 * 1024;
const MAX_TOTAL_STREAM_BYTES = 8 * 1024 * 1024;

// Thrown from the inflate data callback to stop decompression as soon
// as the output budget is exceeded; caught by inflateAttempt below.
const INFLATE_BUDGET_EXCEEDED = new Error('inflate budget exceeded');

interface InflateAttempt {
  data: Uint8Array | null;
  /** True when decompression stopped for the size budget, false for invalid input. */
  exceeded: boolean;
}

/**
 * A streaming inflate with a hard output budget. Feed compressed
 * slices with `push`; each call returns the output chunks produced
 * by that slice (the final chunk is truncated at the budget and
 * `exceeded` is set, after which feeding can stop). `failed` marks
 * invalid input. The caller may stop feeding as soon as enough
 * output has been collected, without reading the rest of the stream.
 */
export interface BoundedInflater {
  push(data: Uint8Array, final?: boolean): Uint8Array[];
  readonly exceeded: boolean;
  readonly failed: boolean;
  readonly outputBytes: number;
}

export function createBoundedInflater(maxBytes: number): BoundedInflater {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    return {
      push: () => [],
      exceeded: true,
      failed: false,
      outputBytes: 0,
    };
  }
  let exceeded = false;
  let failed = false;
  let total = 0;
  const queue: Uint8Array[] = [];
  const inflater = new Inflate((chunk) => {
    if (exceeded || failed) return;
    if (total + chunk.length > maxBytes) {
      const room = maxBytes - total;
      if (room > 0 && chunk.length > 0) {
        queue.push(chunk.slice(0, room));
        total += room;
      }
      exceeded = true;
      throw INFLATE_BUDGET_EXCEEDED;
    }
    total += chunk.length;
    if (chunk.length > 0) queue.push(chunk);
  });
  return {
    push(data: Uint8Array, final = false): Uint8Array[] {
      if (exceeded || failed) return [];
      try {
        inflater.push(data, final);
      } catch (e) {
        if (e === INFLATE_BUDGET_EXCEEDED || exceeded) exceeded = true;
        else failed = true;
      }
      return queue.splice(0, queue.length);
    },
    get exceeded(): boolean {
      return exceeded;
    },
    get failed(): boolean {
      return failed;
    },
    get outputBytes(): number {
      return total;
    },
  };
}

/**
 * Inflate `data` with a hard output budget. Input is fed in slices
 * so feeding stops between slices once the budget is exceeded.
 * Returns null on any failure.
 */
function inflateAttempt(data: Uint8Array, maxBytes: number): InflateAttempt {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) return { data: null, exceeded: true };
  const inflater = createBoundedInflater(maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const SLICE_BYTES = 64 * 1024;
  if (data.length === 0) {
    chunks.push(...inflater.push(data, true));
  } else {
    for (let offset = 0; offset < data.length; offset += SLICE_BYTES) {
      if (inflater.exceeded || inflater.failed) break;
      const end = Math.min(data.length, offset + SLICE_BYTES);
      const produced = inflater.push(data.subarray(offset, end), end === data.length);
      for (const chunk of produced) {
        chunks.push(chunk);
        total += chunk.length;
      }
    }
  }
  if (inflater.exceeded) return { data: null, exceeded: true };
  if (inflater.failed) return { data: null, exceeded: false };
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return { data: out, exceeded: false };
}

/** Inflate `data`, or null when decompression fails or exceeds `maxBytes` of output. */
export function inflateCapped(data: Uint8Array, maxBytes: number): Uint8Array | null {
  return inflateAttempt(data, maxBytes).data;
}

function pdfStreamTextFromLatin1(latin1: string, maxChars = 4000): string {
  const chunks: string[] = [];
  let total = 0;
  let scannedBytes = 0;
  let inflatedBytes = 0;
  const streamRe = /stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(latin1)) !== null) {
    const rawText = match[1] ?? '';
    if (rawText.length > MAX_STREAM_RAW_BYTES) continue;
    scannedBytes += rawText.length;
    if (scannedBytes > MAX_TOTAL_STREAM_BYTES) break;
    const remaining = MAX_TOTAL_STREAM_BYTES - inflatedBytes;
    if (remaining <= 0) break;
    const raw = latin1ToBytes(rawText);
    const attempt = inflateAttempt(raw, remaining);
    let body: Uint8Array;
    if (attempt.data) {
      body = attempt.data;
    } else if (attempt.exceeded) {
      continue; // inflated size would exceed the total budget: skip the stream
    } else {
      body = raw; // uncompressed stream, or another filter
    }
    inflatedBytes += body.length;
    total += collectParenTexts(bytesToLatin1(body), chunks);
    if (total >= maxChars * 2) break;
  }
  return chunks.join(' ').replace(/\s+/g, ' ').trim();
}

/** Join the text drawn by Tj/TJ operators, in stream order (see header). */
export function pdfStreamText(data: Uint8Array, maxChars = 4000): string {
  return pdfStreamTextFromLatin1(bytesToLatin1(data), maxChars);
}

function decodeUtf8Strict(bytes: Uint8Array): string | null {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
      continue;
    }
    let extra = 0;
    let code = 0;
    if ((b0 & 0xe0) === 0xc0) {
      extra = 1;
      code = b0 & 0x1f;
    } else if ((b0 & 0xf0) === 0xe0) {
      extra = 2;
      code = b0 & 0x0f;
    } else if ((b0 & 0xf8) === 0xf0) {
      extra = 3;
      code = b0 & 0x07;
    } else {
      return null;
    }
    for (let j = 1; j <= extra; j += 1) {
      const bj = bytes[i + j];
      if (bj === undefined || (bj & 0xc0) !== 0x80) return null;
      code = (code << 6) | (bj & 0x3f);
    }
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
    out += String.fromCodePoint(code);
    i += extra + 1;
  }
  return out;
}

function decodeUtf16Be(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
  }
  return out;
}

function decodePdfString(raw: Uint8Array): string {
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    return decodeUtf16Be(raw.subarray(2));
  }
  return decodeUtf8Strict(raw) ?? bytesToLatin1(raw);
}

function pdfTitleFromLatin1(latin1: string): string {
  const hexMatch = /\/Title\s*<([0-9A-Fa-f\s]+)>/.exec(latin1);
  if (hexMatch) {
    let hex = (hexMatch[1] ?? '').replace(/\s+/g, '');
    if (hex.length % 2 === 1) hex += '0';
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    const text = decodePdfString(bytes);
    if (text.trim()) return text.replace(/\s+/g, ' ').trim();
  }
  const litMatch = /\/Title\s*\(((?:\\.|[^)])*)\)/.exec(latin1);
  if (litMatch) {
    const unescaped = (litMatch[1] ?? '').replace(/\\([()\\])/g, '$1');
    return decodePdfString(latin1ToBytes(unescaped)).replace(/\s+/g, ' ').trim();
  }
  return '';
}

/**
 * The document's /Title metadata, or '' — often correct in a
 * Word-exported PDF even when the body text is CID-garbled.
 */
export function pdfTitle(data: Uint8Array): string {
  return pdfTitleFromLatin1(bytesToLatin1(data));
}

/** PDF sample with the /Title first, so it lands in the title zone. */
export function pdfSampleText(data: Uint8Array, maxChars = 4000): string {
  // One latin1 pass over the prefix serves both scans.
  const latin1 = bytesToLatin1(data);
  const title = pdfTitleFromLatin1(latin1);
  const body = pdfStreamTextFromLatin1(latin1, maxChars);
  return [title, body].filter(Boolean).join(' ').slice(0, maxChars);
}

const OFFICE_PARTS: Record<string, readonly string[]> = {
  '.docx': ['docProps/core.xml', 'word/document.xml'],
  '.pptx': ['docProps/core.xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide2.xml'],
  '.odt': ['meta.xml', 'content.xml'],
  '.odp': ['meta.xml', 'content.xml'],
};

/** Leading bytes of an Office part read for text sampling. */
export const OFFICE_PART_SAMPLE_BYTES = 512 * 1024;

const OFFICE_PART_BYTES = OFFICE_PART_SAMPLE_BYTES;

// --- selective ZIP reading ---------------------------------------------------
// Office files are ZIP archives. Inflating the whole archive (media
// included) is the slowest way to sample one, so only the wanted
// entries are located through the central directory and inflated.

const ZIP_EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_LOCAL_SIG = 0x04034b50;
const MAX_ZIP_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_ZIP_COMPRESSED_BYTES = 32 * 1024 * 1024;

export interface ZipEntryInfo {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  /** CRC-32 recorded in the central directory (unsigned). */
  crc32: number;
}

export interface ZipEocd {
  cdOffset: number;
  cdSize: number;
  totalEntries: number;
}

function u16le(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function u32le(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

/**
 * Locate the End Of Central Directory record. `tail` is the last slice
 * of the archive and `tailBase` its absolute offset in the file.
 * Resolves the Zip64 record when the classic fields are saturated and
 * the record itself lies inside `tail`.
 */
export function findZipEocd(tail: Uint8Array, tailBase: number): ZipEocd | null {
  if (tail.length < 22) return null;
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let pos = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (u32le(view, i) === ZIP_EOCD_SIG) {
      pos = i;
      break;
    }
  }
  if (pos < 0) return null;
  const total16 = u16le(view, pos + 10);
  const cdSize32 = u32le(view, pos + 12);
  const cdOffset32 = u32le(view, pos + 16);
  if (total16 !== 0xffff && cdSize32 !== 0xffffffff && cdOffset32 !== 0xffffffff) {
    return { cdOffset: cdOffset32, cdSize: cdSize32, totalEntries: total16 };
  }
  // Zip64: the locator sits immediately before this record.
  const locPos = pos - 20;
  if (locPos < 0 || u32le(view, locPos) !== ZIP64_LOCATOR_SIG) return null;
  const recordOffset = Number(view.getBigUint64(locPos + 8, true));
  const recordPos = recordOffset - tailBase;
  if (!Number.isSafeInteger(recordOffset) || recordPos < 0 || recordPos + 56 > tail.length) return null;
  if (u32le(view, recordPos) !== ZIP64_EOCD_SIG) return null;
  const totalEntries = Number(view.getBigUint64(recordPos + 32, true));
  const cdSize = Number(view.getBigUint64(recordPos + 40, true));
  const cdOffset = Number(view.getBigUint64(recordPos + 48, true));
  if (!Number.isSafeInteger(totalEntries) || !Number.isSafeInteger(cdSize) || !Number.isSafeInteger(cdOffset)) {
    return null;
  }
  return { cdOffset, cdSize, totalEntries };
}

/** Parse central-directory bytes into entry metadata. */
export function parseZipCentralDirectory(cd: Uint8Array): ZipEntryInfo[] {
  const entries: ZipEntryInfo[] = [];
  const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  let pos = 0;
  while (pos + 46 <= cd.length) {
    if (u32le(view, pos) !== ZIP_CENTRAL_SIG) break;
    const method = u16le(view, pos + 10);
    const crc32 = u32le(view, pos + 16);
    let uncompressedSize = u32le(view, pos + 24);
    let compressedSize = u32le(view, pos + 20);
    let localOffset = u32le(view, pos + 42);
    const nameLen = u16le(view, pos + 28);
    const extraLen = u16le(view, pos + 30);
    const commentLen = u16le(view, pos + 32);
    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    if (extraStart + extraLen > cd.length) break;
    // Zip64 extra field (0x0001): values follow for saturated fields
    // in the order uncompressed, compressed, offset, disk.
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      let p = extraStart;
      const extraEnd = extraStart + extraLen;
      while (p + 4 <= extraEnd) {
        const tag = u16le(view, p);
        const size = u16le(view, p + 2);
        if (tag === 0x0001) {
          let q = p + 4;
          const take = (): number => {
            const value = Number(view.getBigUint64(q, true));
            q += 8;
            return value;
          };
          if (uncompressedSize === 0xffffffff) uncompressedSize = take();
          if (compressedSize === 0xffffffff) compressedSize = take();
          if (localOffset === 0xffffffff) localOffset = take();
          break;
        }
        p += 4 + size;
      }
    }
    const name = decodeUtf8Lenient(cd.subarray(nameStart, nameStart + nameLen));
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset, crc32 });
    pos = extraStart + extraLen + commentLen;
  }
  return entries;
}

/** Byte length of a local file header (30 bytes + name + extra), or null. */
export function zipEntryDataOffset(localHeader: Uint8Array): number | null {
  if (localHeader.length < 30) return null;
  const view = new DataView(localHeader.buffer, localHeader.byteOffset, localHeader.byteLength);
  if (u32le(view, 0) !== ZIP_LOCAL_SIG) return null;
  return 30 + u16le(view, 26) + u16le(view, 28);
}

/**
 * Inflate one ZIP entry; null for unsupported methods or entries over
 * `maxBytes` of uncompressed output (default MAX_ZIP_ENTRY_BYTES).
 */
export function inflateZipEntry(
  data: Uint8Array,
  method: number,
  uncompressedSize: number,
  maxBytes: number = MAX_ZIP_ENTRY_BYTES,
): Uint8Array | null {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) return null;
  if (data.length > MAX_ZIP_COMPRESSED_BYTES || uncompressedSize > maxBytes) return null;
  if (method === 0) return data.length > maxBytes ? null : data;
  if (method !== 8) return null;
  const inflated = inflateCapped(data, maxBytes);
  if (!inflated || inflated.length > maxBytes) return null;
  return inflated;
}

/** ZIP parts sampled for an Office extension (empty when unsupported). */
export function officeWantedParts(extension: string): readonly string[] {
  return OFFICE_PARTS[extension.toLowerCase()] ?? [];
}

function xmlUnescape(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Sample text from already-extracted Office parts (title first). */
export function officeTextFromEntries(
  entries: ReadonlyMap<string, Uint8Array>,
  extension: string,
  maxChars = 4000,
): string {
  const parts = OFFICE_PARTS[extension.toLowerCase()];
  if (!parts) return '';
  const pieces: string[] = [];
  for (const part of parts) {
    const raw = entries.get(part);
    if (!raw) continue;
    const xml = decodeUtf8Lenient(raw.subarray(0, OFFICE_PART_BYTES));
    if (part === 'docProps/core.xml' || part === 'meta.xml') {
      const m = /<dc:title>([\s\S]*?)<\/dc:title>/.exec(xml);
      if (m) pieces.push(xmlUnescape(m[1] ?? '').trim());
      continue;
    }
    // Tags become spaces so words across runs/paragraphs don't glue.
    pieces.push(xmlUnescape(xml.replace(/<[^>]+>/g, ' ')));
    if (pieces.join('').length >= maxChars) break;
  }
  return pieces.join(' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

/**
 * Text of a .docx/.pptx/.odt/.odp held whole in memory: title metadata
 * first (it lands in the title zone), then the first body parts.
 * Only the wanted ZIP entries are inflated. '' for broken files.
 */
export function officeSampleText(data: Uint8Array, extension: string, maxChars = 4000): string {
  const wanted = new Set(officeWantedParts(extension));
  if (wanted.size === 0) return '';
  const eocd = findZipEocd(data, 0);
  if (!eocd) return '';
  const cd = data.subarray(eocd.cdOffset, eocd.cdOffset + eocd.cdSize);
  const entries = new Map<string, Uint8Array>();
  for (const info of parseZipCentralDirectory(cd)) {
    if (!wanted.has(info.name)) continue;
    const headerLen = zipEntryDataOffset(data.subarray(info.localOffset, info.localOffset + 30));
    if (headerLen === null) continue;
    const compressed = data.subarray(
      info.localOffset + headerLen,
      info.localOffset + headerLen + info.compressedSize,
    );
    const inflated = inflateZipEntry(compressed, info.method, info.uncompressedSize);
    if (inflated) entries.set(info.name, inflated);
  }
  return officeTextFromEntries(entries, extension, maxChars);
}

