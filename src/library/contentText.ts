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

function isPdfWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\0';
}

/**
 * Collect `(text)` literals in `body[start..end)`, optionally only
 * those drawn by a following Tj operator. Index-based scanning: the
 * search position only moves forward, so adversarial input (many
 * opening parens with no closing one) costs one linear pass instead
 * of rescanning the tail for every candidate opening.
 */
function collectParenRange(
  bodyLatin1: string,
  start: number,
  end: number,
  chunks: string[],
  limit: number,
  requireTj: boolean,
): number {
  let added = 0;
  let pos = start;
  while (pos < end && added < limit) {
    const open = bodyLatin1.indexOf('(', pos);
    if (open < 0 || open >= end) break;
    let close = -1;
    for (let i = open + 1; i < end; i += 1) {
      const ch = bodyLatin1[i];
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === ')') {
        close = i;
        break;
      }
    }
    if (close < 0) break;
    if (requireTj) {
      let p = close + 1;
      while (p < end && isPdfWhitespace(bodyLatin1[p])) p += 1;
      if (bodyLatin1[p] !== 'T' || bodyLatin1[p + 1] !== 'j') {
        pos = close + 1;
        continue;
      }
    }
    const text = decodeUtf8Lenient(latin1ToBytes(bodyLatin1.slice(open + 1, close))).trim();
    if (text) {
      chunks.push(text);
      added += text.length;
    }
    pos = close + 1;
  }
  return added;
}

function collectParenTexts(bodyLatin1: string, chunks: string[], limit: number): number {
  let added = collectParenRange(bodyLatin1, 0, bodyLatin1.length, chunks, limit, true);
  // TJ arrays come second, matching the order text has always been
  // collected in. Each array is visited once; the scan position only
  // moves forward across the whole body.
  let pos = 0;
  while (pos < bodyLatin1.length && added < limit) {
    const open = bodyLatin1.indexOf('[', pos);
    if (open < 0) break;
    const close = bodyLatin1.indexOf(']', open + 1);
    if (close < 0) break;
    let p = close + 1;
    while (p < bodyLatin1.length && isPdfWhitespace(bodyLatin1[p])) p += 1;
    if (bodyLatin1[p] === 'T' && bodyLatin1[p + 1] === 'J') {
      added += collectParenRange(bodyLatin1, open + 1, close, chunks, limit - added, false);
    }
    pos = close + 1;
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
  // Queue pieces stay small even when the inflater emits one large
  // chunk for a slice, so a caller draining between pushes never
  // receives a single unbounded piece. The pieces are views (no copy)
  // except the truncated tail at the budget.
  const QUEUE_PIECE_BYTES = 256 * 1024;
  const queueChunk = (chunk: Uint8Array): void => {
    for (let offset = 0; offset < chunk.length; offset += QUEUE_PIECE_BYTES) {
      queue.push(chunk.subarray(offset, Math.min(chunk.length, offset + QUEUE_PIECE_BYTES)));
    }
  };
  const inflater = new Inflate((chunk) => {
    if (exceeded || failed) return;
    if (total + chunk.length > maxBytes) {
      const room = maxBytes - total;
      if (room > 0 && chunk.length > 0) {
        queueChunk(chunk.slice(0, room));
        total += room;
      }
      exceeded = true;
      throw INFLATE_BUDGET_EXCEEDED;
    }
    total += chunk.length;
    if (chunk.length > 0) queueChunk(chunk);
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
  // Index-based stream search: each `stream … endstream` span is
  // visited once and the search position never moves backwards, so
  // the whole scan is linear in the input. Oversized spans are passed
  // over by length alone, without copying their bytes.
  let pos = 0;
  while (pos < latin1.length && total < maxChars * 2) {
    const streamAt = latin1.indexOf('stream', pos);
    if (streamAt < 0) break;
    let dataStart = streamAt + 6;
    if (latin1[dataStart] !== '\r' && latin1[dataStart] !== '\n') {
      pos = streamAt + 6;
      continue;
    }
    while (latin1[dataStart] === '\r' || latin1[dataStart] === '\n') dataStart += 1;
    let endAt = latin1.indexOf('endstream', dataStart);
    let rawEnd = -1;
    while (endAt >= 0) {
      if (
        endAt > dataStart &&
        (latin1[endAt - 1] === '\r' || latin1[endAt - 1] === '\n')
      ) {
        rawEnd = endAt;
        while (rawEnd > dataStart && (latin1[rawEnd - 1] === '\r' || latin1[rawEnd - 1] === '\n')) {
          rawEnd -= 1;
        }
        break;
      }
      endAt = latin1.indexOf('endstream', endAt + 1);
    }
    if (endAt < 0 || rawEnd < 0) break;
    const nextPos = endAt + 9;
    const rawLength = rawEnd - dataStart;
    if (rawLength > MAX_STREAM_RAW_BYTES) {
      pos = nextPos;
      continue;
    }
    scannedBytes += rawLength;
    if (scannedBytes > MAX_TOTAL_STREAM_BYTES) break;
    const remaining = MAX_TOTAL_STREAM_BYTES - inflatedBytes;
    if (remaining <= 0) break;
    const raw = latin1ToBytes(latin1.slice(dataStart, rawEnd));
    const attempt = inflateAttempt(raw, remaining);
    let body: Uint8Array;
    if (attempt.data) {
      body = attempt.data;
    } else if (attempt.exceeded) {
      pos = nextPos;
      continue; // inflated size would exceed the total budget: skip the stream
    } else {
      body = raw; // uncompressed stream, or another filter
    }
    inflatedBytes += body.length;
    total += collectParenTexts(bytesToLatin1(body), chunks, maxChars * 2 - total);
    pos = nextPos;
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

const MAX_TITLE_SCAN_CHARS = 64 * 1024;
const TITLE_HEX_OR_SPACE_RE = /[0-9A-Fa-f\s]/;
const TITLE_SPACE_RE = /\s/;

/**
 * The /Title value, found by index-based scanning with a bounded
 * lookahead per candidate: a long run of hex-like characters with no
 * closing bracket ends the candidate instead of being rescanned for
 * every later `/Title` occurrence.
 */
function pdfTitleFromLatin1(latin1: string): string {
  let pos = 0;
  while (pos < latin1.length) {
    const at = latin1.indexOf('/Title', pos);
    if (at < 0) break;
    let p = at + 6;
    while (p < latin1.length && TITLE_SPACE_RE.test(latin1[p] ?? '')) p += 1;
    if (latin1[p] !== '<') {
      pos = at + 6;
      continue;
    }
    const start = p + 1;
    let end = start;
    let closed = false;
    let valid = true;
    while (end < latin1.length && end - start <= MAX_TITLE_SCAN_CHARS) {
      const ch = latin1[end] ?? '';
      if (ch === '>') {
        closed = true;
        break;
      }
      if (!TITLE_HEX_OR_SPACE_RE.test(ch)) {
        valid = false;
        break;
      }
      end += 1;
    }
    if (!closed || !valid) {
      pos = at + 6;
      continue;
    }
    let hex = latin1.slice(start, end).replace(/\s+/g, '');
    if (hex.length % 2 === 1) hex += '0';
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    const text = decodePdfString(bytes);
    if (text.trim()) return text.replace(/\s+/g, ' ').trim();
    break; // the first well-formed hex title wins, even when empty
  }
  pos = 0;
  while (pos < latin1.length) {
    const at = latin1.indexOf('/Title', pos);
    if (at < 0) break;
    let p = at + 6;
    while (p < latin1.length && TITLE_SPACE_RE.test(latin1[p] ?? '')) p += 1;
    if (latin1[p] !== '(') {
      pos = at + 6;
      continue;
    }
    const start = p + 1;
    let end = start;
    let closed = false;
    while (end < latin1.length && end - start <= MAX_TITLE_SCAN_CHARS) {
      const ch = latin1[end];
      if (ch === '\\') {
        end += 2;
        continue;
      }
      if (ch === ')') {
        closed = true;
        break;
      }
      end += 1;
    }
    if (!closed) {
      pos = at + 6;
      continue;
    }
    const unescaped = latin1.slice(start, end).replace(/\\([()\\])/g, '$1');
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
  /** General-purpose flag bits recorded in the central directory. */
  flags: number;
}

export interface ZipEocd {
  cdOffset: number;
  cdSize: number;
  totalEntries: number;
  /** Offset of this end-of-central-directory record itself, when known. */
  eocdOffset?: number;
  /** Byte length of the archive comment following the record, when known. */
  commentLength?: number;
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
  // Scan from the end, but prefer a candidate whose declared comment
  // ends exactly at the end of the slice: a signature occurring
  // inside the archive comment itself must not shadow the real
  // record. When no candidate ends the slice exactly (a truncated
  // tail read), fall back to the last signature seen.
  let pos = -1;
  let fallback = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (u32le(view, i) !== ZIP_EOCD_SIG) continue;
    if (fallback < 0) fallback = i;
    if (i + 22 + u16le(view, i + 20) === tail.length) {
      pos = i;
      break;
    }
  }
  if (pos < 0) pos = fallback;
  if (pos < 0) return null;
  const total16 = u16le(view, pos + 10);
  const cdSize32 = u32le(view, pos + 12);
  const cdOffset32 = u32le(view, pos + 16);
  if (total16 !== 0xffff && cdSize32 !== 0xffffffff && cdOffset32 !== 0xffffffff) {
    return {
      cdOffset: cdOffset32,
      cdSize: cdSize32,
      totalEntries: total16,
      eocdOffset: tailBase + pos,
      commentLength: u16le(view, pos + 20),
    };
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
  return {
    cdOffset,
    cdSize,
    totalEntries,
    eocdOffset: tailBase + pos,
    commentLength: u16le(view, pos + 20),
  };
}

export interface ParseZipCentralDirectoryOptions {
  /**
   * When true, a truncated or malformed directory throws instead of
   * returning the entries collected so far. The default tolerant
   * mode serves text sampling, where a partial result is harmless.
   */
  strict?: boolean;
}

/** Parse central-directory bytes into entry metadata. */
export function parseZipCentralDirectory(
  cd: Uint8Array,
  opts: ParseZipCentralDirectoryOptions = {},
): ZipEntryInfo[] {
  const strict = opts.strict === true;
  const fail = (): never => {
    throw new Error('invalid zip central directory');
  };
  const entries: ZipEntryInfo[] = [];
  const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  let pos = 0;
  while (pos + 46 <= cd.length) {
    if (u32le(view, pos) !== ZIP_CENTRAL_SIG) {
      if (strict) fail();
      break;
    }
    const flags = u16le(view, pos + 8);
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
    if (extraStart + extraLen > cd.length || extraStart + extraLen + commentLen > cd.length) {
      if (strict) fail();
      break;
    }
    // Zip64 extra field (0x0001): values follow for saturated fields
    // in the order uncompressed, compressed, offset, disk.
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      let p = extraStart;
      const extraEnd = extraStart + extraLen;
      while (p + 4 <= extraEnd) {
        const tag = u16le(view, p);
        const size = u16le(view, p + 2);
        const fieldEnd = p + 4 + size;
        if (fieldEnd > extraEnd) {
          if (strict) fail();
          break;
        }
        if (tag === 0x0001) {
          let q = p + 4;
          const take = (): number | null => {
            if (q + 8 > fieldEnd) return null;
            const value = Number(view.getBigUint64(q, true));
            q += 8;
            return value;
          };
          if (uncompressedSize === 0xffffffff) {
            const value = take();
            if (value === null) {
              if (strict) fail();
              break;
            }
            uncompressedSize = value;
          }
          if (compressedSize === 0xffffffff) {
            const value = take();
            if (value === null) {
              if (strict) fail();
              break;
            }
            compressedSize = value;
          }
          if (localOffset === 0xffffffff) {
            const value = take();
            if (value === null) {
              if (strict) fail();
              break;
            }
            localOffset = value;
          }
          break;
        }
        p += 4 + size;
      }
    }
    if (
      strict &&
      (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff)
    ) {
      fail();
    }
    const name = decodeUtf8Lenient(cd.subarray(nameStart, nameStart + nameLen));
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset, crc32, flags });
    pos = extraStart + extraLen + commentLen;
  }
  if (strict && pos !== cd.length) fail();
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

/**
 * Replace each `<…>` tag with one space by forward index search, so a
 * long run of `<` characters with no `>` costs one linear pass.
 * An unterminated `<` at the end is kept as text, as before.
 */
function xmlWithoutTags(xml: string): string {
  let out = '';
  let pos = 0;
  for (;;) {
    const open = xml.indexOf('<', pos);
    if (open < 0) {
      out += xml.slice(pos);
      break;
    }
    const close = xml.indexOf('>', open + 1);
    if (close < 0) {
      out += xml.slice(pos);
      break;
    }
    out += xml.slice(pos, open);
    out += ' ';
    pos = close + 1;
  }
  return out;
}

/** One numeric character reference, or U+FFFD when the code point is invalid. */
function codePointFromReference(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
    return '\uFFFD';
  }
  return String.fromCodePoint(value);
}

function xmlUnescape(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => codePointFromReference(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => codePointFromReference(Number.parseInt(dec, 10)))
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
      const open = xml.indexOf('<dc:title>');
      if (open >= 0) {
        const start = open + '<dc:title>'.length;
        const close = xml.indexOf('</dc:title>', start);
        if (close >= 0) pieces.push(xmlUnescape(xml.slice(start, close)).trim());
      }
      continue;
    }
    // Tags become spaces so words across runs/paragraphs don't glue.
    pieces.push(xmlUnescape(xmlWithoutTags(xml)));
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
  const seen = new Set<string>();
  for (const info of parseZipCentralDirectory(cd)) {
    if (!wanted.has(info.name)) continue;
    // First occurrence of a part wins; later duplicates are not
    // inflated again, bounding the work by the wanted part count.
    if (seen.has(info.name)) continue;
    seen.add(info.name);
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

