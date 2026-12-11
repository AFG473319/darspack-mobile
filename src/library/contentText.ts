/**
 * Minimal PDF text scanning (متن PDF) — port of desktop `core/pdftext.py`.
 *
 * School PDFs exported from Word keep text in FlateDecode content
 * streams as `(text) Tj` / `[(a) 10 (b)] TJ` operators. Scanning those
 * covers the common case without a PDF library. An empty result is
 * normal (scanned page, CID-font glyph ids) and callers fall back to
 * the filename heuristic.
 */
import { inflateSync, unzipSync } from 'fflate';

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

/** Join the text drawn by Tj/TJ operators, in stream order (see header). */
export function pdfStreamText(data: Uint8Array, maxChars = 4000): string {
  const latin1 = bytesToLatin1(data);
  const chunks: string[] = [];
  let total = 0;
  const streamRe = /stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(latin1)) !== null) {
    const raw = latin1ToBytes(match[1] ?? '');
    let body: Uint8Array;
    try {
      body = inflateSync(raw);
    } catch {
      body = raw; // uncompressed stream, or another filter
    }
    total += collectParenTexts(bytesToLatin1(body), chunks);
    if (total >= maxChars * 2) break;
  }
  return chunks.join(' ').replace(/\s+/g, ' ').trim();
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

/**
 * The document's /Title metadata, or '' — often correct in a
 * Word-exported PDF even when the body text is CID-garbled.
 */
export function pdfTitle(data: Uint8Array): string {
  const latin1 = bytesToLatin1(data);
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

/** PDF sample with the /Title first, so it lands in the title zone. */
export function pdfSampleText(data: Uint8Array, maxChars = 4000): string {
  const title = pdfTitle(data);
  const body = pdfStreamText(data, maxChars);
  return [title, body].filter(Boolean).join(' ').slice(0, maxChars);
}

const OFFICE_PARTS: Record<string, string[]> = {
  '.docx': ['docProps/core.xml', 'word/document.xml'],
  '.pptx': ['docProps/core.xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide2.xml'],
  '.odt': ['meta.xml', 'content.xml'],
  '.odp': ['meta.xml', 'content.xml'],
};

const OFFICE_PART_BYTES = 512 * 1024;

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

/**
 * Text of a .docx/.pptx/.odt/.odp: title metadata first (it lands in
 * the title zone), then the first body parts. '' for broken files.
 */
export function officeSampleText(data: Uint8Array, extension: string, maxChars = 4000): string {
  const parts = OFFICE_PARTS[extension.toLowerCase()];
  if (!parts) return '';
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data);
  } catch {
    return '';
  }
  const pieces: string[] = [];
  for (const part of parts) {
    const raw = entries[part];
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

